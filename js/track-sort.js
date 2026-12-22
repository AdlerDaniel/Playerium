import {saveSort} from './sort-preferences.js';
import {icons} from './design-icons.js';

export function updateSortDirection(button,ascending,description) {
 button.innerHTML=icons.direction;
 button.dataset.ascending=String(ascending);
 button.title=description;
 button.setAttribute('aria-label',description);
}

export function changeTrackSort(ui,field,toggle=true,direction){
 if(['album','search'].includes(ui.currentView?.type)){
   const prev=ui.currentView.sort;
   ui.currentView.sort={field,asc:direction??(toggle&&prev?.field===field?!prev.asc:field!=='dateAdded')};
   if(ui.currentView.type==='search'&&ui.searchSession?.sort)ui.searchSession.sort();
   else ui.refreshCurrentView();
   return;
 }
 ui.sortAsc=direction ?? (toggle&&ui.sortBy===field?!ui.sortAsc:field!=='dateAdded');
 ui.sortBy=field;ui.tableSortExplicit=true;saveSort(ui);
 const scroll=document.getElementById('mainScrollContainer'),top=scroll?.scrollTop||0;
 ui.refreshCurrentView();if(scroll)scroll.scrollTop=top;
}
