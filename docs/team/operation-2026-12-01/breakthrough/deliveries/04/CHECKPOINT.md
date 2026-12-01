# №4 · Koscode

Ветка `breakthrough/04-koscode-20261201`. Исходный SHA `e721dde7be1dac0fef6c26cad38694a81725538d` из [#723](https://github.com/RLM-Company/Nexus-OS/pull/723). [#733](https://github.com/RLM-Company/Nexus-OS/pull/733) входит в базу. Вход пользователя — `/code-agent`.

## Реальный Git и восстановление OCI

В `packages/tool-runtime/test/code-agent-git.oci.test.ts` проверяются провал и успешный прогон точного двухфайлового патча, конфликт изменённого входного снимка, timeout, отмена и повторная проверка исправленного снимка тем же исполнителем после каждого прерывания. Квитанция сохраняет digest, журнал, exit status, stdout, stderr и подтверждение очистки. Временный Git-репозиторий не имеет remote.

Действующий GitHub job «Code sandbox isolation» уже вызывает этот тест с закреплённым образом и сохраняет OCI-квитанцию. Локальный OCI требует Docker или Podman и разрешённый образ. Квитанция адаптера формируется отдельно через production API и аутентифицированный HTTP executor с локальным Node-исполнителем для фикстуры.

Локально прошли 2 проверки рабочей петли с Git-фикстурой и 77 проверок runtime. OCI-тест локально пропущен, Docker/Podman и закреплённый образ отсутствуют.

```bash
KOSCODE_FIXTURE_REPORT="$PWD/fixture-receipt.json" pnpm --filter @cosmora/api exec vitest run test/code-agent-workbench.acceptance.test.ts
CODE_AGENT_TEST_IMAGE="$APPROVED_LOCAL_IMAGE_ID" CODE_AGENT_TEST_RUNTIME=docker CODE_AGENT_GIT_REPORT_DIR="$PWD/oci-evidence" pnpm --filter @cosmora/tool-runtime exec vitest run test/code-agent-git.oci.test.ts
```

Для продуктового Draft PR требуются назначенный отдельный репозиторий, ветка, исходный SHA, разрешённая модель, проверенный executor и отдельное согласие на одну запись.
