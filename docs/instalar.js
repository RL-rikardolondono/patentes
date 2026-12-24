/* SkyNet Genesis · Botón «Instalar» (directiva 28 nov 2026). Sin código dentro de las etiquetas. */
(function(){
  var ev=null;
  var instalada=function(){try{return matchMedia("(display-mode: standalone)").matches||navigator.standalone===true||window.top!==window}catch(e){return true}};
  window.addEventListener("beforeinstallprompt",function(e){e.preventDefault();ev=e;});
  window.addEventListener("appinstalled",function(){ev=null;var b=document.getElementById("btn-instalar");if(b)b.remove();});
  function poner(){
    if(instalada()||document.getElementById("btn-instalar"))return;
    var ref=document.getElementById("btn-salir")||document.getElementById("estado");if(!ref)return;
    var b=document.createElement("button");b.id="btn-instalar";b.className="btn sec peq";b.style.marginLeft="8px";b.type="button";b.innerHTML='⬇<span class="t"> Instalar</span>';b.setAttribute("aria-label","Instalar Patent-IA");
    b.title="Instalar Patent-IA en este equipo";ref.insertAdjacentElement("beforebegin",b);
  }
  document.addEventListener("click",function(e){
    var b=e.target&&e.target.closest&&e.target.closest("#btn-instalar");if(!b)return;
    if(ev){ev.prompt();ev.userChoice.finally(function(){ev=null;});return;}
    var ios=/iphone|ipad|ipod/i.test(navigator.userAgent);
    alert(ios?"Para instalar Patent-IA: toque Compartir y luego «Agregar a inicio».":"Para instalar Patent-IA: abra el menú ⋮ del navegador y elija «Instalar Patent-IA» (o «Agregar a la pantalla de inicio»).");
  });
  new MutationObserver(poner).observe(document.documentElement,{childList:true,subtree:true});
  if(document.readyState!=="loading")poner();else document.addEventListener("DOMContentLoaded",poner);
})();
