/**
 * The Mac app zooms its web view (MacZoom in AppDelegate.swift), and WebKit
 * then lays a framed page's boxes out zoomed but may leave its text at the
 * unzoomed size, so pages in the side panel came out with tiny text. The app's
 * own page fixes that with text-size-adjust (mac-app.css), which doesn't reach
 * into a frame.
 *
 * Which value lets text follow the zoom differs between WebKit setups (`none`
 * on the Mac, `auto` or a percentage in the iPad simulator), so this measures:
 * canvas text isn't affected by page zoom and says how wide a sample should
 * be, and the first value that gets there is kept. Again on resize, which is
 * what a zoom change looks like from inside.
 *
 * Runs inside the frame. AppDelegate.swift injects the same script into every
 * frame, which covers the Browser tab's cross-origin pages; keep them in step.
 */
export const FRAME_TEXT_ZOOM_SCRIPT = `<script>(function(){
var P="-webkit-text-size-adjust",R=document.documentElement;
function put(v){[R,document.body].forEach(function(e){if(e)v?e.style.setProperty(P,v,"important"):e.style.removeProperty(P)})}
function fit(){
if(!document.body)return;
var c=document.createElement("canvas").getContext("2d");if(!c)return;
c.font="100px Helvetica";var want=c.measureText("Hamburgefonstiv").width;if(!want)return;
var s=document.createElement("span");s.textContent="Hamburgefonstiv";
s.style.cssText="all:initial;position:absolute;visibility:hidden;white-space:nowrap;font:100px Helvetica";
s.style.setProperty(P,"inherit");document.body.appendChild(s);
function got(){return s.getBoundingClientRect().width/want}
put("");var r=got();
if(Math.abs(r-1)>.03){
var t=["none","auto",Math.round(100/r)+"%"],ok=false;
for(var i=0;i<t.length&&!ok;i++){put(t[i]);ok=Math.abs(got()-1)<=.03}
if(!ok)put("")}
s.remove()}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",fit);else fit();
var w;addEventListener("resize",function(){clearTimeout(w);w=setTimeout(fit,150)})
})()</script>`

/** Only the Mac app zooms its web view; App.tsx sets the class. */
export const needsFrameTextZoom = () => document.documentElement.classList.contains('mac-app')
