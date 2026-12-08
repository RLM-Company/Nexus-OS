import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { defaultAdaptiveSettings, parseAdaptiveSettings, type AdaptiveSettings, type IdentityContext } from "@cosmora/contracts";
export class AdaptiveUIStore {
  constructor(private readonly sql:DatabaseSync){}
  private writable(owner:string):boolean {
    return !this.sql.prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'").get(owner);
  }
  read(owner:string):AdaptiveSettings {
    const row=this.sql.prepare("SELECT settings_json FROM adaptive_ui_profiles WHERE owner_id=?").get(owner) as {settings_json:string}|undefined;
    if(!row)return defaultAdaptiveSettings();
    const settings=parseAdaptiveSettings(JSON.parse(row.settings_json) as unknown);
    if(!settings)throw Error("ADAPTIVE_UI_CORRUPT");
    return settings;
  }
  save(owner:string,raw:unknown,undo=false):AdaptiveSettings|null {
    const next=parseAdaptiveSettings(raw);
    if(!next||JSON.stringify(next).length>60000)return null;
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      if(!this.writable(owner))throw Error("OWNER_DATA_FENCED");
      const current=this.read(owner);
      if(next.version!==current.version)throw Error("ADAPTIVE_UI_CONFLICT");
      const row=this.sql.prepare("SELECT previous_json FROM adaptive_ui_profiles WHERE owner_id=?").get(owner) as {previous_json:string|null}|undefined;
      const previous=undo&&row?.previous_json?parseAdaptiveSettings(JSON.parse(row.previous_json) as unknown):null;
      if(undo&&!previous)throw Error("ADAPTIVE_UI_NO_HISTORY");
      const saved={...(previous??next),version:current.version+1};
      this.sql.prepare(`INSERT INTO adaptive_ui_profiles(owner_id,version,settings_json,previous_json,updated_at)
      VALUES(?,?,?,?,?) ON CONFLICT(owner_id) DO UPDATE SET version=excluded.version,settings_json=excluded.settings_json,previous_json=excluded.previous_json,updated_at=excluded.updated_at`)
        .run(owner,saved.version,JSON.stringify(saved),JSON.stringify(current),new Date().toISOString());
      this.sql.exec("COMMIT");
      return saved;
    } catch(error){this.sql.exec("ROLLBACK");throw error;}
  }
}
export function registerAdaptiveUIRoutes(app:FastifyInstance,store:AdaptiveUIStore,identityFor:(request:FastifyRequest)=>IdentityContext):void{
  const path="/api/v1/adaptive-ui";
  app.get(path,(request,reply)=>{reply.header("Cache-Control","private, no-store");return store.read(identityFor(request).owner_id);});
  const save=(undo:boolean)=> (request:FastifyRequest,reply:import("fastify").FastifyReply)=>{
    reply.header("Cache-Control","private, no-store");
    try{
      const result=store.save(identityFor(request).owner_id,request.body,undo);
      return result??reply.code(400).send({error:"INVALID_ADAPTIVE_UI"});
    }catch(error){
      if(error instanceof Error&&["ADAPTIVE_UI_CONFLICT","ADAPTIVE_UI_NO_HISTORY","OWNER_DATA_FENCED"].includes(error.message))
        return reply.code(error.message==="OWNER_DATA_FENCED"?423:409).send({error:error.message});
      throw error;
    }
  };
  app.put(path,{bodyLimit:65536},save(false));
  app.post(path+"/undo",{bodyLimit:65536},save(true));
}
