export const sortKey='playerium_sort_v1';
export function saveSort(ui){
 try{localStorage.setItem(sortKey,JSON.stringify({
  librarySort:ui.librarySort||'default',librarySortAsc:ui.librarySortAsc??true,
  sortBy:ui.sortBy||'dateAdded',sortAsc:!!ui.sortAsc,tableSortExplicit:!!ui.tableSortExplicit
 }));}catch{}
}
export function restoreSort(ui){
 try{
  const v=JSON.parse(localStorage.getItem(sortKey));
  if(!v)return;
  if(['default','title','recent'].includes(v.librarySort)){
   ui.librarySort=v.librarySort;ui.librarySortAsc=!!v.librarySortAsc;
  }
  if(['dateAdded','title','artist','duration'].includes(v.sortBy)){
   ui.sortBy=v.sortBy;ui.sortAsc=!!v.sortAsc;ui.tableSortExplicit=!!v.tableSortExplicit;
  }
 }catch{}
}
