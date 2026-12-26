// Only enable against the organization's approved credential backend.
export const officialLogin = import.meta.env.VITE_VERIFIED_LOGIN === 'true' &&
  Boolean(import.meta.env.VITE_API_BASE_URL?.startsWith('https://'));

export const isBusinessRole = role => !officialLogin && role !== 'citizen' && accounts.some(a=>a.id===role);

export const accounts = [
  ['citizen', 'Citizen', 'CIT', 'home', 'Plan trips, find shelters and report hazards.'],
  ['field_crew', 'Field Crew', 'CREW', 'crew', 'View assigned incidents and verify reports.'],
  ['dispatcher', 'Dispatcher', 'DSP', 'officer', 'Review incidents and coordinate response teams.'],
  ['commander', 'Commander', 'CMD', 'officer', 'Monitor regional incidents and response operations.'],
  ['admin', 'Admin', 'ADM', 'ops', 'Review operations, sensors and audit logs.'],
  ['transport_officer', 'Transport Officer', 'TRN', 'transport', 'Monitor public transport routes.'],
  ['depot_manager', 'Depot Manager', 'DEP', 'transport', 'Monitor depot vehicles.'],
  ['district_officer', 'District Officer', 'DST', 'transport', 'Review district disruptions.'],
  ['gov_admin', 'Government Admin', 'GOV', 'transport', 'Monitor public transport operations.'],
  ...(!officialLogin ? [['driver', 'Driver', '', 'business', 'Submit road reports to your team.']] : []),
  ['company_admin', 'Company Admin', 'ORG', 'company', 'View company fleet operations.'],
  ['fleet_manager', 'Fleet Manager', 'FLT', 'company', 'Monitor assigned trips.'],
  ['safety_officer', 'Safety Officer', 'SAF', 'company', 'Review reported hazards.'],
].map(([id, label, prefix, view, desc]) => ({ id, label, sample: prefix + '-DEMO', view, desc }));
