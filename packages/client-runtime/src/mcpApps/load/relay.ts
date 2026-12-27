import { MCP_APP_DOCUMENT_MESSAGE, MCP_APP_DOCUMENT_TIMEOUT_MS } from "@t3tools/shared/mcpApp";
import { MCP_APP_LOAD_TIMEOUT_MS } from "./core.ts";

// The top frame alone can enable actions. Each pending probe retains the gate value
// from when the relay received the app's message, even if its answer arrives later.
// The frame is fixed because heights in flow, `vh` included, are zero in Nitro's Android view.
export function makeMcpAppRelayDocument(
  src: string,
  allow: string,
  secret: string,
  proof: string,
  readOnly: boolean,
  transport: "react-native" | "nitro",
) {
  const scriptValue = (value: string) => JSON.stringify(value).replace(/</g, "\\u003c");
  // oxlint-disable-next-line t3code/no-untranslated-copy -- The relay contains only HTML and JavaScript.
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
<style>html,body{margin:0;height:100%;background:transparent}iframe{border:0;position:fixed;width:100%;height:100%}</style></head>
<body><script>(function(){
var frame=document.createElement("iframe"),secret=${scriptValue(secret)},proof=${scriptValue(proof)};
var port,live=true,loaded=false,actions=${!readOnly},timeout,unconfirmed=new Map(),probe=0;
var send=function(m,allowed){var u=navigator.userActivation;window.ReactNativeWebView.postMessage(JSON.stringify({secret:secret,active:!!(u&&u.isActive)&&document.activeElement===frame,actions:allowed,message:m}));};
var dispose=function(){
  live=false;
  clearTimeout(timeout);
  if(port){port.onmessage=null;port.close();port=undefined;}
  unconfirmed.clear();
};
var stop=function(reason){dispose();send({t3:reason});};
var host=function(m){
  if(!live||!port)return;
  if(m.enableActions===true)actions=true;
  else if("message" in m)port.postMessage({message:m.message,origin:location.origin});
};
window.addEventListener("pagehide",function(e){if(e.isTrusted&&live)stop(port?"navigated":"link");});
frame.addEventListener("load",function(){
  if(!live)return;
  if(loaded){stop(port?"navigated":"link");return;}
  loaded=true;
  send({t3:"loaded"});
  if(!port){
    clearTimeout(timeout);
    timeout=setTimeout(function(){stop("link-timeout");},${MCP_APP_DOCUMENT_TIMEOUT_MS});
  }
});
window.addEventListener("message",function(e){
  if(!live)return;
  ${
    transport === "nitro"
      ? `if(e.source===window){
    if(e.data&&typeof e.data==="object")host(e.data);
    return;
  }`
      : ""
  }
  if(e.source!==frame.contentWindow)return;
  if(!port){
    if(!e.data||e.data.t3!==${scriptValue(MCP_APP_DOCUMENT_MESSAGE)}||e.data.proof!==proof||e.ports.length!==1){
      for(var candidate of e.ports)candidate.close();
      stop("link");
      return;
    }
    clearTimeout(timeout);
    port=e.ports[0];
    send({t3:"linked"});
    port.onmessage=function(r){
      if(!live||!r.data)return;
      if(r.data.closed===true){stop("navigated");return;}
      var key=r.data.alive;
      var pending=unconfirmed.get(key);
      if(!pending)return;
      unconfirmed.delete(key);
      send(pending.message,pending.actions);
    };
    return;
  }
  if(unconfirmed.size>=256)return;
  unconfirmed.set(probe,{message:e.data,actions:actions});
  port.postMessage({alive:probe++});
});
${transport === "react-native" ? "window.__t3McpAppReceive=host;" : ""}
frame.setAttribute("sandbox","allow-scripts allow-forms");
frame.setAttribute("allow",${scriptValue(allow)});
frame.setAttribute("referrerpolicy","no-referrer");
frame.src=${scriptValue(src)};
timeout=setTimeout(function(){stop("load-timeout");},${MCP_APP_LOAD_TIMEOUT_MS});
document.body.append(frame);
})();</script></body></html>`;
}
