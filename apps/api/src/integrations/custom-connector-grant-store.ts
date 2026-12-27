import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  CustomConnectorDraft,
  CustomScope,
  CustomConnectorStore
} from "./custom-connector-store.js";
import type { CustomCredentialCipher } from "./custom-connector-credentials.js";
import { accountOperation, providerAccount } from "./custom-connector-account.js";

type GrantRow = {
  account_check: number;
  revision: number;
  generation: string;
  operation_ids_json: string;
  credential_ciphertext: string | null;
  expires_at: number;
  max_calls: number;
  calls_admitted: number;
  oauth_profile_sha256: string | null;
  oauth_access_expires_at: number | null;
  oauth_refresh_ciphertext: string | null;
  oauth_refresh_state: "disabled" | "ready" | "refreshing" | "reauth_required";
  oauth_refresh_remaining: number;
};
type CreateGrant = {
  check_account?: boolean;
  revision: number;
  draft_sha256: string;
  operations: string[];
  credential: unknown;
  lifetime_seconds: number;
  max_calls: number;
};
type OAuthAuthorization = {
  requirement: Extract<
    NonNullable<CustomConnectorDraft["operations"][number]["exact_auth"]>,
    { kind: "oauth2" }
  >;
  expiresAt: number;
  expectedGeneration: string | null;
  profileSha256: string;
  refreshToken?: string;
};
type Credential = ReturnType<CustomCredentialCipher["open"]> | { kind: "none" };

export class CustomConnectorGrantStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly drafts: CustomConnectorStore,
    private readonly cipher: CustomCredentialCipher,
    private readonly now = Date.now,
    private readonly oauthAllowed: (
      draft: CustomConnectorDraft,
      operation: string
    ) => string | undefined = () => undefined
  ) {}

  private transaction<T>(scope: CustomScope, callback: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.drafts.assertScope(scope);
      const result = callback();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private row(scope: CustomScope, id: string) {
    return this.db
      .prepare(
        "SELECT revision,generation,operation_ids_json,credential_ciphertext,expires_at,max_calls,calls_admitted,oauth_profile_sha256,oauth_access_expires_at,oauth_refresh_ciphertext,oauth_refresh_state,oauth_refresh_remaining,account_check FROM kosmora_custom_connector_grants WHERE owner_id=? AND project_id=? AND connector_id=?"
      )
      .get(scope.ownerId, scope.projectId, id) as GrantRow | undefined;
  }

  private metadata(row: GrantRow) {
    return {
      ...(row.account_check === 1 ? { check_account: true } : {}),
      revision: row.revision,
      generation: row.generation,
      operations: JSON.parse(row.operation_ids_json) as string[],
      expires_at: row.expires_at,
      max_calls: row.max_calls,
      calls_admitted: row.calls_admitted,
      credential_configured: row.credential_ciphertext !== null,
      oauth_access_expires_at: row.oauth_access_expires_at,
      oauth_refresh_state: row.oauth_refresh_state,
      oauth_refresh_remaining: row.oauth_refresh_remaining
    };
  }

  status(scope: CustomScope, id: string) {
    const saved = this.drafts.read(scope, id);
    const row = this.row(scope, id);
    if (!row) return { connected: false, grant: null };
    return {
      connected:
        saved.state === "draft" &&
        saved.revision === row.revision &&
        row.expires_at > this.now() &&
        row.calls_admitted < row.max_calls &&
        row.oauth_refresh_state !== "refreshing" &&
        row.oauth_refresh_state !== "reauth_required" &&
        (JSON.parse(row.operation_ids_json) as string[]).every(
          (operation) =>
            saved.draft.operations.find((candidate) => candidate.id === operation)?.exact_auth
              ?.kind !== "oauth2" || this.oauthUsable(saved.draft, operation, row)
        ),
      grant: this.metadata(row)
    };
  }

  connect(scope: CustomScope, id: string, input: CreateGrant) {
    return this.connectInternal(scope, id, input);
  }

  connectOAuth(
    scope: CustomScope,
    id: string,
    input: CreateGrant,
    authorization: OAuthAuthorization
  ) {
    return this.connectInternal(scope, id, input, authorization);
  }

  private connectInternal(
    scope: CustomScope,
    id: string,
    input: CreateGrant,
    oauth?: OAuthAuthorization
  ) {
    return this.transaction(scope, () => {
      if (oauth && (this.row(scope, id)?.generation ?? null) !== oauth.expectedGeneration)
        throw Error("CUSTOM_GRANT_CHANGED");
      const saved = this.drafts.read(scope, id);
      if (
        saved.state !== "draft" ||
        saved.revision !== input.revision ||
        saved.draft.draft_sha256 !== input.draft_sha256
      )
        throw Error("CUSTOM_REVISION_CONFLICT");
      if (
        !Number.isSafeInteger(input.lifetime_seconds) ||
        input.lifetime_seconds < 60 ||
        input.lifetime_seconds > 86400 ||
        !Number.isSafeInteger(input.max_calls) ||
        input.max_calls < 1 ||
        input.max_calls > 100 ||
        !Array.isArray(input.operations) ||
        !input.operations.length ||
        input.operations.length > 32 ||
        new Set(input.operations).size !== input.operations.length
      )
        throw Error("CUSTOM_GRANT_INPUT_INVALID");
      const operations = [...input.operations]
        .sort()
        .map((operation) => saved.draft.operations.find((candidate) => candidate.id === operation));
      const first = operations[0]?.exact_auth;
      if (
        input.check_account &&
        (first?.kind !== "bearer" || !providerAccount(saved.draft.base_url) || input.max_calls < 2)
      )
        throw Error("CUSTOM_ACCOUNT_UNSUPPORTED");
      if (
        !first ||
        operations.some(
          (op) => !op?.exact_auth || JSON.stringify(op.exact_auth) !== JSON.stringify(first)
        )
      )
        throw Error("CUSTOM_AUTH_REQUIREMENT_UNSUPPORTED");
      const credentialScope = {
        ...scope,
        connectorId: id,
        revision: saved.revision,
        draftSha256: saved.draft.draft_sha256,
        baseUrl: saved.draft.base_url
      };
      let ciphertext: string | null = null;
      let expiresAt = this.now() + input.lifetime_seconds * 1000;
      if (first.kind === "oauth2") {
        if (
          !oauth ||
          !/^[a-f0-9]{64}$/u.test(oauth.profileSha256) ||
          input.operations.some(
            (operation) => this.oauthAllowed(saved.draft, operation) !== oauth.profileSha256
          ) ||
          JSON.stringify(oauth.requirement) !== JSON.stringify(first) ||
          !Number.isSafeInteger(oauth.expiresAt) ||
          oauth.expiresAt <= this.now() + 5000
        )
          throw Error("CUSTOM_OAUTH_REQUIRED");
        if (!oauth.refreshToken) expiresAt = Math.min(expiresAt, oauth.expiresAt);
      } else if (oauth) throw Error("CUSTOM_AUTH_REQUIREMENT_MISMATCH");
      if (first.kind === "none") {
        if (input.credential !== null) throw Error("CUSTOM_CREDENTIAL_NOT_REQUIRED");
      } else {
        ciphertext = this.cipher.seal(credentialScope, input.credential);
        const value = this.cipher.open(credentialScope, ciphertext);
        if (
          value.kind !== (first.kind === "oauth2" ? "bearer" : first.kind) ||
          (first.kind === "api_key" &&
            (value.kind !== "api_key" || value.name.toLowerCase() !== first.name))
        )
          throw Error("CUSTOM_AUTH_REQUIREMENT_MISMATCH");
      }
      const generation = randomUUID();
      const refreshCiphertext = oauth?.refreshToken
        ? this.cipher.seal(
            {
              ...credentialScope,
              purpose: "oauth-refresh:" + generation + ":" + oauth.profileSha256
            },
            { kind: "bearer", value: oauth.refreshToken }
          )
        : null;
      this.db
        .prepare(
          "INSERT INTO kosmora_custom_connector_grants(owner_id,project_id,connector_id,revision,generation,operation_ids_json,credential_ciphertext,expires_at,max_calls,calls_admitted,created_at) VALUES(?,?,?,?,?,?,?,?,?,0,?) ON CONFLICT(owner_id,project_id,connector_id) DO UPDATE SET revision=excluded.revision,generation=excluded.generation,operation_ids_json=excluded.operation_ids_json,credential_ciphertext=excluded.credential_ciphertext,expires_at=excluded.expires_at,max_calls=excluded.max_calls,calls_admitted=0,created_at=excluded.created_at"
        )
        .run(
          scope.ownerId,
          scope.projectId,
          id,
          saved.revision,
          generation,
          JSON.stringify([...input.operations].sort()),
          ciphertext,
          expiresAt,
          input.max_calls,
          new Date(this.now()).toISOString()
        );
      this.db
        .prepare(
          "UPDATE kosmora_custom_connector_grants SET account_check=?,oauth_profile_sha256=?,oauth_access_expires_at=?,oauth_refresh_ciphertext=?,oauth_refresh_state=?,oauth_refresh_remaining=? WHERE generation=?"
        )
        .run(
          input.check_account === true ? 1 : 0,
          oauth?.profileSha256 ?? null,
          oauth?.expiresAt ?? null,
          refreshCiphertext,
          refreshCiphertext ? "ready" : "disabled",
          refreshCiphertext ? 24 : 0,
          generation
        );
      return this.status(scope, id);
    });
  }

  revoke(scope: CustomScope, id: string, generation: string) {
    return this.transaction(scope, () => {
      const row = this.row(scope, id);
      if (!row || row.generation !== generation) throw Error("CUSTOM_GRANT_CHANGED");
      this.db
        .prepare(
          "DELETE FROM kosmora_custom_connector_grants WHERE owner_id=? AND project_id=? AND connector_id=? AND generation=?"
        )
        .run(scope.ownerId, scope.projectId, id, generation);
      return { connected: false };
    });
  }

  assertActive(
    scope: CustomScope,
    id: string,
    revision: number,
    generation: string,
    operation: string
  ) {
    const saved = this.drafts.read(scope, id);
    const row = this.row(scope, id);
    if (
      !row ||
      row.generation !== generation ||
      row.revision !== revision ||
      saved.state !== "draft" ||
      saved.revision !== revision ||
      row.expires_at <= this.now() ||
      (operation === accountOperation
        ? row.account_check !== 1 ||
          !row.credential_ciphertext ||
          !providerAccount(saved.draft.base_url)
        : !(JSON.parse(row.operation_ids_json) as string[]).includes(operation))
    )
      throw Error("CUSTOM_GRANT_CHANGED");
    const requirement = saved.draft.operations.find(
      (candidate) => candidate.id === operation
    )?.exact_auth;
    if (requirement?.kind === "oauth2" && !this.oauthUsable(saved.draft, operation, row))
      throw Error("CUSTOM_OAUTH_UNAVAILABLE");
    return { saved, row };
  }

  private oauthUsable(draft: CustomConnectorDraft, operation: string, row: GrantRow) {
    return Boolean(
      row.oauth_profile_sha256 &&
      this.oauthAllowed(draft, operation) === row.oauth_profile_sha256 &&
      row.oauth_access_expires_at !== null &&
      (row.oauth_access_expires_at > this.now() + 5000 ||
        row.oauth_refresh_state === "refreshing" ||
        (row.oauth_refresh_state === "ready" &&
          row.oauth_refresh_remaining > 0 &&
          row.oauth_refresh_ciphertext))
    );
  }

  /** Burn the refresh credential durably BEFORE dispatch. A crash or uncertain
   * result cannot cause a retry. The old access token is not usable during refresh. */
  claimRefresh(
    scope: CustomScope,
    id: string,
    revision: number,
    generation: string,
    operation: string
  ) {
    return this.transaction(scope, () => {
      const { saved, row } = this.assertActive(scope, id, revision, generation, operation);
      if (row.calls_admitted >= row.max_calls) throw Error("CUSTOM_GRANT_LIMIT");
      if (row.oauth_refresh_state === "refreshing" || row.oauth_refresh_state === "reauth_required")
        throw Error("CUSTOM_OAUTH_REAUTH_REQUIRED");
      if (row.oauth_access_expires_at === null || row.oauth_access_expires_at > this.now() + 5000)
        return null;
      if (
        row.oauth_refresh_state !== "ready" ||
        !row.oauth_refresh_ciphertext ||
        !row.oauth_profile_sha256 ||
        row.oauth_refresh_remaining < 1
      )
        throw Error("CUSTOM_OAUTH_REAUTH_REQUIRED");
      const purpose = "oauth-refresh:" + generation + ":" + row.oauth_profile_sha256;
      const credentialScope = {
        ...scope,
        connectorId: id,
        revision,
        draftSha256: saved.draft.draft_sha256,
        baseUrl: saved.draft.base_url
      };
      const token = this.cipher.open({ ...credentialScope, purpose }, row.oauth_refresh_ciphertext);
      if (token.kind !== "bearer") throw Error("CUSTOM_OAUTH_REAUTH_REQUIRED");
      const changed = this.db
        .prepare(
          "UPDATE kosmora_custom_connector_grants SET oauth_refresh_ciphertext=NULL,credential_ciphertext=NULL,oauth_refresh_state='refreshing',oauth_refresh_remaining=oauth_refresh_remaining-1 WHERE generation=? AND oauth_refresh_state='ready'"
        )
        .run(generation).changes;
      if (changed !== 1) throw Error("CUSTOM_OAUTH_REAUTH_REQUIRED");
      return {
        refreshToken: token.value,
        profileSha256: row.oauth_profile_sha256,
        saved
      };
    });
  }

  finishRefresh(
    scope: CustomScope,
    id: string,
    revision: number,
    generation: string,
    operation: string,
    grant: { accessToken: string; refreshToken: string; expiresAt: number },
    profileSha256: string
  ) {
    return this.transaction(scope, () => {
      const { saved, row } = this.assertActive(scope, id, revision, generation, operation);
      if (
        row.oauth_refresh_state !== "refreshing" ||
        row.oauth_profile_sha256 !== profileSha256 ||
        !Number.isSafeInteger(grant.expiresAt) ||
        grant.expiresAt <= this.now() + 5000
      )
        throw Error("CUSTOM_OAUTH_REAUTH_REQUIRED");
      const credentialScope = {
        ...scope,
        connectorId: id,
        revision,
        draftSha256: saved.draft.draft_sha256,
        baseUrl: saved.draft.base_url
      };
      const access = this.cipher.seal(credentialScope, {
        kind: "bearer",
        value: grant.accessToken
      });
      const refresh =
        row.oauth_refresh_remaining > 0
          ? this.cipher.seal(
              {
                ...credentialScope,
                purpose: "oauth-refresh:" + generation + ":" + profileSha256
              },
              { kind: "bearer", value: grant.refreshToken }
            )
          : null;
      const changed = this.db
        .prepare(
          "UPDATE kosmora_custom_connector_grants SET credential_ciphertext=?,oauth_access_expires_at=?,oauth_refresh_ciphertext=?,oauth_refresh_state=? WHERE generation=? AND oauth_refresh_state='refreshing'"
        )
        .run(access, grant.expiresAt, refresh, refresh ? "ready" : "disabled", generation).changes;
      if (changed !== 1) throw Error("CUSTOM_OAUTH_REAUTH_REQUIRED");
    });
  }

  failRefresh(scope: CustomScope, generation: string) {
    // A replacement or deleted owner must not be modified by a late result.
    try {
      this.transaction(scope, () => {
        this.db
          .prepare(
            "UPDATE kosmora_custom_connector_grants SET oauth_refresh_state='reauth_required',oauth_refresh_ciphertext=NULL,credential_ciphertext=NULL,oauth_refresh_remaining=0 WHERE owner_id=? AND project_id=? AND generation=? AND oauth_refresh_state='refreshing'"
          )
          .run(scope.ownerId, scope.projectId, generation);
      });
    } catch {
      /* Already fenced; the deleted or fenced grant is unusable. */
    }
  }

  // Keep the opaque HTTP validator out of approvals, UI and audit details.
  // The envelope can only be opened for this grant, proposal and original URL.
  recordVersion(
    scope: CustomScope,
    id: string,
    revision: number,
    generation: string,
    operation: string,
    fingerprint: string,
    purpose:
      | "record-version"
      | "github-issue-number"
      | "gitlab-issue-iid"
      | "created-record-id"
      | "verified-account" = "record-version"
  ) {
    const { saved } = this.assertActive(scope, id, revision, generation, operation);
    const context = {
      ...scope,
      connectorId: id,
      revision,
      draftSha256: saved.draft.draft_sha256,
      baseUrl: saved.draft.base_url,
      purpose: purpose + ":" + generation + ":" + fingerprint
    };
    return {
      seal: (value: string) => this.cipher.seal(context, { kind: "bearer", value }),
      open: (envelope: string) => this.cipher.open(context, envelope).value
    };
  }

  /** Count before network, never refund an unknown external outcome. */
  admit(
    scope: CustomScope,
    id: string,
    revision: number,
    generation: string,
    operation: string
  ): Credential {
    return this.transaction(scope, () => {
      const { saved, row } = this.assertActive(scope, id, revision, generation, operation);
      if (row.calls_admitted >= row.max_calls) throw Error("CUSTOM_GRANT_LIMIT");
      if (
        row.oauth_access_expires_at !== null &&
        (row.oauth_access_expires_at <= this.now() + 5000 ||
          !row.credential_ciphertext ||
          row.oauth_refresh_state === "refreshing" ||
          row.oauth_refresh_state === "reauth_required")
      )
        throw Error("CUSTOM_OAUTH_REAUTH_REQUIRED");
      const credential =
        row.credential_ciphertext === null
          ? { kind: "none" as const }
          : this.cipher.open(
              {
                ...scope,
                connectorId: id,
                revision,
                draftSha256: saved.draft.draft_sha256,
                baseUrl: saved.draft.base_url
              },
              row.credential_ciphertext
            );
      const changed = this.db
        .prepare(
          "UPDATE kosmora_custom_connector_grants SET calls_admitted=calls_admitted+1 WHERE owner_id=? AND project_id=? AND connector_id=? AND generation=? AND calls_admitted<max_calls"
        )
        .run(scope.ownerId, scope.projectId, id, generation).changes;
      if (changed !== 1) throw Error("CUSTOM_GRANT_LIMIT");
      return credential;
    });
  }
}
