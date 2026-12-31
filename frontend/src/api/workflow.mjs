// One transition table for the private team API and practice UI.
export const labels={citizen:'Citizen',driver:'Driver',field_crew:'Field Crew',dispatcher:'Dispatcher',commander:'Commander',admin:'Admin',company_admin:'Company Admin',safety_officer:'Safety Officer',fleet_manager:'Fleet Manager',transport_officer:'Transport Officer',district_officer:'District Officer',depot_manager:'Depot Manager',gov_admin:'Government Admin'};
export const stages={
 Reported:['field_crew','Assigned'],
 Assigned:['field_crew','Accepted'],
 Accepted:['field_crew','Arrived'],
 Arrived:['field_crew','Field verified','Disputed'],
 Disputed:['dispatcher','Recheck','Rejected'],
 Recheck:['field_crew','Field verified','Disputed'],
 'Field verified':['dispatcher','Dispatch verified','Recheck'],
 'Dispatch verified':['commander','Approved','Recheck'],
 Approved:['field_crew','Work completed'],
 'Safety review':['safety_officer','Safety cleared','Recheck'],
 'Safety cleared':['fleet_manager','Approved'],
 'Diversion requested':['transport_officer','Proposed'],
 Proposed:['district_officer','Authorized','Recheck'],
 Authorized:['depot_manager','Diverted'],
 Diverted:['field_crew','Work completed'],
 'Work completed':['district_officer','Resolved','Recheck'],
 'Reopen service':['gov_admin','Resolved','Recheck']
};
export function decisions(row,role){
 const step=stages[row.status];
 if(!step||!(step[0]===role||(role==='company_admin'&&row.status==='Work completed'&&row.track==='fleet')))return [];
 return step.slice(1).map(s=>{
   if(row.status==='Dispatch verified'&&s==='Approved')return ({fleet:'Safety review',bus:'Diversion requested'})[row.track]||s;
   if(s==='Work completed'&&row.track==='bus')return 'Reopen service';
   return s;
 });
}
export const needsNote=status=>!['Assigned','Accepted','Arrived'].includes(status);
export const nextRole=status=>labels[stages[status]?.[0]]||'Closed';

// A dispute is a review request, never a verified hazard.
export function inQueue(role,status){
  if(role==='dispatcher')return !['Reported','Assigned','Accepted','Arrived','Recheck'].includes(status);
  if(role==='commander')return !['Reported','Assigned','Accepted','Arrived','Recheck','Field verified','Disputed'].includes(status);
  return true;
}
