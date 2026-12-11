/* One shared, idempotent responsive navbar controller. */
(function(){
 if(window.__LG_NAV_CONTROLLER__)return;
 window.__LG_NAV_CONTROLLER__=true;
 function init(){
  const trigger=document.getElementById("menuBtn");
  const panel=document.getElementById("navLinks");
  const close=document.getElementById("navCloseBtn");
  if(!trigger||!panel)return;
  let backdrop=document.getElementById("navBackdrop");
  if(!backdrop){backdrop=document.createElement("button");backdrop.type="button";backdrop.id="navBackdrop";backdrop.className="nav-backdrop";backdrop.setAttribute("aria-label","Close navigation menu");backdrop.tabIndex=-1;document.body.appendChild(backdrop);}
  function isOpen(){return panel.classList.contains("active");}
  function setOpen(open){
   panel.classList.toggle("active",open);
   backdrop.classList.toggle("active",open);
   trigger.setAttribute("aria-expanded",String(open));
   trigger.setAttribute("aria-label",open?"Close navigation menu":"Open navigation menu");
   trigger.textContent="☰";
   document.body.classList.toggle("nav-menu-open",open);
   if(open){if(close)close.focus({preventScroll:true});}
   else{trigger.focus({preventScroll:true});}
  }
  trigger.addEventListener("click",function(){setOpen(!isOpen());});
  if(close)close.addEventListener("click",function(){setOpen(false);});
  backdrop.addEventListener("click",function(){setOpen(false);});
  panel.querySelectorAll("a").forEach(function(link){link.addEventListener("click",function(){setOpen(false);});});
  document.addEventListener("keydown",function(event){
   if(!isOpen())return;
   if(event.key==="Escape"){setOpen(false);return;}
   if(event.key==="Tab"){
    const focusable=Array.from(panel.querySelectorAll('a[href],button:not([disabled])')).filter(function(el){return el.offsetParent!==null;});
    if(!focusable.length)return;
    const first=focusable[0],last=focusable[focusable.length-1];
    if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
    else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
   }
  });
  window.addEventListener("resize",function(){if(window.innerWidth>1100&&isOpen())setOpen(false);});
 }
 if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init,{once:true});else init();
})();