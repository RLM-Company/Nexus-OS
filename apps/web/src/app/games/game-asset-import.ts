import type {GameProjectV2} from "@cosmora/contracts/game-project-v2";
import {siteResourceFromBytes} from "../sites/site-resource-upload";
export function gameAssetFromBytes(name:string,bytes:Uint8Array):GameProjectV2["assets"][number]{
 if(!/\.wav$/iu.test(name))return siteResourceFromBytes(name,bytes);
 if(bytes.length<44||bytes.length>65536)throw Error("INVALID_WAV");
 const ascii=(offset:number)=>String.fromCharCode(...bytes.slice(offset,offset+4));
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 if(ascii(0)!=="RIFF"||ascii(8)!=="WAVE"||view.getUint32(4,true)!==bytes.length-8)throw Error("INVALID_WAV");
 let validFormat=false,data=false;for(let i=12;i+8<=bytes.length;){const length=view.getUint32(i+4,true);if(length>bytes.length-i-8)throw Error("INVALID_WAV");const kind=ascii(i);if(kind==="fmt "&&length>=16){const channels=view.getUint16(i+10,true),rate=view.getUint32(i+12,true),bits=view.getUint16(i+22,true);validFormat=view.getUint16(i+8,true)===1&&channels>=1&&channels<=2&&rate>=8000&&rate<=48000&&[8,16].includes(bits);}if(kind==="data"&&length>0)data=true;i+=8+length+(length%2);}
 if(!validFormat||!data)throw Error("INVALID_WAV");
 let binary="";for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
 return {name:(name.replace(/\.wav$/iu,"").replace(/[^a-zA-Z0-9_-]/gu,"-").slice(0,60)||"sound")+".wav",media_type:"audio/wav",data_base64:btoa(binary)};
}
