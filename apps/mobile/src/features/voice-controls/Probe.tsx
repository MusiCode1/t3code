import {useAtomValue} from "@effect/atom-react";
import {useEffect,useRef,useState} from "react";
import {mobilePreferencesAtom} from "../../state/preferences";
import {environmentThreadShells} from "../../state/threads";
import {markLaunchSettled} from "../../lib/launchSettled";
import {androidVoiceOverlay as native} from "./io/androidVoiceOverlay";
import {createEmptyAssistantThread} from "./assistant/createAssistantThread";
import {assistantDestinationsAtom} from "./assistant/assistantDestinations";
import {requestAssistantVoice,ExternalLaunch} from "./assistant/androidAssistant";
import {useThreadVoiceControls} from "./useThreadVoiceControls";
import type {ScopedThreadRef} from "@t3tools/contracts";
export function Probe(){
  const prefs=useAtomValue(mobilePreferencesAtom);
  const settings=prefs._tag==="Success"?prefs.value:null;
  const project=settings?.assistantProject;
  const destinations=useAtomValue(assistantDestinationsAtom);
  const shells=useAtomValue(environmentThreadShells.threadShellsAtom);
  const [ref,setRef]=useState<ScopedThreadRef|null>(null);
  const started=useRef(false);
  const status=project?destinations.statuses.get(project.environmentId):"loading";
  useEffect(()=>{
    markLaunchSettled();
    native?.probeStage("surface "+status+" enabled="+Boolean(settings?.assistantExternal));
    if(started.current||!settings?.assistantExternal||!project||status!=="ready")return;
    started.current=true;
    void createEmptyAssistantThread(project).then(created=>{
      native?.probeStage("created="+Boolean(created));
      if(created)setRef(created);
    });
  },[project,status,settings]);
  const thread=shells.find(t=>t.id===ref?.threadId&&t.environmentId===ref.environmentId);
  return thread&&ref?<Session thread={thread} target={ref}/>:null;
}
function Session({thread,target}:{thread:Parameters<typeof useThreadVoiceControls>[0]["thread"],target:ScopedThreadRef}){
  useThreadVoiceControls({thread,threadRef:target,canOperate:true,canRead:true,connected:true,blocked:false,liveBlocked:false,pendingRequest:false,activeThreadBusy:false,setupRunning:false,canSteerActiveTurn:false,followUpBehavior:"queue",onModeChange:()=>{},dismissKeyboard:()=>{},liveTransport:undefined,probe:true});
  useEffect(()=>{
    native?.probeStage("mounted");
    const external=new ExternalLaunch("record",native!.elapsedRealtime!()+25000,()=>native?.probeStage("rejected"),true);
    requestAssistantVoice({ref:target,mode:"read",external});
  },[target]);
  return null;
}
