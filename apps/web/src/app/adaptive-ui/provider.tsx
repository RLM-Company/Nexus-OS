"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { defaultAdaptiveProfile, parseAdaptiveSettings, type AdaptiveProfile, type AdaptiveSettings } from "@cosmora/contracts";

type AdaptiveContextValue = {
  settings: AdaptiveSettings | null;
  profile: AdaptiveProfile;
  error: string | null;
  save: (next:AdaptiveSettings,undo?:boolean)=>Promise<AdaptiveSettings>;
  reload: ()=>Promise<void>;
};
const AdaptiveContext=createContext<AdaptiveContextValue|null>(null);
export function useAdaptiveUI(){
  const value=useContext(AdaptiveContext);
  if(!value)throw Error("AdaptiveUIProvider missing");
  return value;
}
const defaultProfile=defaultAdaptiveProfile();
export function AdaptiveUIProvider({children}:{children:ReactNode}){
  const [settings,setSettings]=useState<AdaptiveSettings|null>(null);
  const [error,setError]=useState<string|null>(null);
  const sequence=useRef(0);
  const pathname=usePathname();
  const reload=useCallback(async()=>{
    const generation=++sequence.current;
    try{
      const response=await fetch("/api/v1/adaptive-ui",{cache:"no-store",credentials:"same-origin",signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw Error("Настройки интерфейса недоступны.");
      const next=parseAdaptiveSettings(await response.json() as unknown);
      if(!next)throw Error("Некорректная конфигурация интерфейса.");
      if(sequence.current===generation){setSettings(next);setError(null);}
    }catch(cause){
      if(sequence.current===generation){setSettings(null);setError(cause instanceof Error?cause.message:"Ошибка загрузки.");}
    }
  },[]);
  useEffect(()=>{
    // Never use a persisted browser cache shared by different accounts.
    void reload();
    const focus=()=>void reload();
    window.addEventListener("focus",focus);
    return ()=>{++sequence.current;window.removeEventListener("focus",focus);};
  },[pathname,reload]);
  const profile=settings?.profiles.find(p=>p.name===settings.active)??defaultProfile;
  useEffect(()=>{
    const root=document.documentElement;
    root.dataset.adaptiveTheme=profile.theme;
    root.dataset.adaptiveAccent=profile.accent;
    root.dataset.adaptiveFont=profile.font;
    root.dataset.adaptiveDensity=profile.density;
    root.dataset.adaptiveRadius=String(profile.radius);
    if(profile.reducedMotion)root.dataset.adaptiveMotion="reduced";
    else delete root.dataset.adaptiveMotion;
    return ()=>{
      delete root.dataset.adaptiveTheme;delete root.dataset.adaptiveAccent;delete root.dataset.adaptiveFont;
      delete root.dataset.adaptiveDensity;delete root.dataset.adaptiveRadius;delete root.dataset.adaptiveMotion;
    };
  },[profile]);
  const save=useCallback(async(next:AdaptiveSettings,undo=false)=>{
    if(!parseAdaptiveSettings(next))throw Error("Некорректная конфигурация.");
    const generation=++sequence.current;
    const response=await fetch("/api/v1/adaptive-ui"+(undo?"/undo":""),{
      method:undo?"POST":"PUT",headers:{"content-type":"application/json"},credentials:"same-origin",
      body:JSON.stringify(next),signal:AbortSignal.timeout(15000)
    });
    if(!response.ok){
      if(response.status===409){await reload();throw Error("Версия изменилась или нет истории. Проверьте настройки и повторите.");}
      throw Error("Сервер не сохранил настройки.");
    }
    const saved=parseAdaptiveSettings(await response.json() as unknown);
    if(!saved)throw Error("Некорректный ответ сервера.");
    if(sequence.current===generation){setSettings(saved);setError(null);}
    else void reload();
    return saved;
  },[reload]);
  return <AdaptiveContext.Provider value={{settings,profile,error,save,reload}}>{children}</AdaptiveContext.Provider>;
}
export function withProfile(settings:AdaptiveSettings,profile:AdaptiveProfile):AdaptiveSettings {
  return {...settings,profiles:settings.profiles.map(p=>p.name===settings.active?profile:p),active:profile.name};
}
