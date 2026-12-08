/* ================= Copy to the clipboard (copy.js) =================
   The Copy last reply panel and the list of replies are gone (2026-11-16). `/copy` inside the session is the way to copy a reply.
   What stays is copyOut(), which live.js uses to copy a Shift-drag or Option-drag selection from the terminal.
   Write text to the clipboard. The page tries the browser's own clipboard first. If the Mac app's web view refuses, the page
   sends the text to the app, which writes the Mac pasteboard (message {type:'copy', text}). build.py puts this file after work.js. */
async function copyOut(text){
  try{ if(!navigator.clipboard||!navigator.clipboard.writeText) throw new Error('no clipboard'); await navigator.clipboard.writeText(text); return 'page'; }
  catch(e){}
  const h=window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.desk;
  if(h){ try{ h.postMessage({type:'copy',text}); return 'app'; }catch(e){} }
  return '';
}
