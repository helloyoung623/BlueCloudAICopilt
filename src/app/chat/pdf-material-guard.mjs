// Dedicated parser worker only, never imported by the application main thread.
// No remote fetch or nested workers are needed for byte-only text extraction.
// Defense in depth, not a security boundary against a compromised PDF parser.
const denied=()=>{throw new Error('PDF worker network and nested workers are disabled')}
for(const name of ['fetch','XMLHttpRequest','WebSocket','EventSource','WebTransport','Worker','SharedWorker','importScripts']){
  if(name in globalThis)Object.defineProperty(globalThis,name,{value:denied,writable:false,configurable:false})
}
