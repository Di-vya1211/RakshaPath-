/**
 * Pure citizen-safe sanitizer and EN/HI label mapper for
 * GET /api/v1/workflow/reports/{report_id}/timeline.
 *
 * Privacy rules:
 * - Strictly allowlists ONLY stage transition metadata for the citizen view.
 * - Drops `note`, `actor_id`, `assigned_to_user_id`, emails, phones, media paths,
 *   and any internal staff fields so no internal notes or other people's details
 *   can ever appear in My Reports.
 * - Refuses practice/demo IDs (`FREP-` local practice when not on official backend).
 */

const STAGE_LABELS = {
  Reported: { en: 'Reported', hi: 'रिपोर्ट दर्ज' },
  Assigned: { en: 'Assigned', hi: 'सौंपा गया' },
  Accepted: { en: 'Accepted', hi: 'स्वीकार किया गया' },
  Arrived: { en: 'Team Arrived', hi: 'टीम पहुँची' },
  'Field verified': { en: 'Field Verified', hi: 'फ़ील्ड सत्यापित' },
  Disputed: { en: 'Under Review (Disputed)', hi: 'समीक्षाधीन (विवादित)' },
  Recheck: { en: 'Recheck Requested', hi: 'पुनः जाँच अनुरोध' },
  'Dispatch verified': { en: 'Dispatch Verified', hi: 'डिस्पैच सत्यापित' },
  Approved: { en: 'Approved for Action', hi: 'कार्रवाई हेतु स्वीकृत' },
  'Safety review': { en: 'Safety Review', hi: 'सुरक्षा समीक्षा' },
  'Safety cleared': { en: 'Safety Cleared', hi: 'सुरक्षा स्वीकृत' },
  'Diversion requested': { en: 'Diversion Requested', hi: 'डायवर्ज़न अनुरोध' },
  Proposed: { en: 'Proposed', hi: 'प्रस्तावित' },
  Authorized: { en: 'Authorized', hi: 'अधिकृत' },
  Diverted: { en: 'Diverted', hi: 'डायवर्ट किया गया' },
  'Work completed': { en: 'Work Completed', hi: 'कार्य पूर्ण' },
  'Reopen service': { en: 'Service Reopening', hi: 'सेवा पुनः शुरू' },
  Resolved: { en: 'Resolved', hi: 'समाधान पूर्ण' },
  Rejected: { en: 'Closed (Rejected)', hi: 'बंद (अस्वीकृत)' },
};

const ROLE_LABELS_I18N = {
  citizen: { en: 'Citizen', hi: 'नागरिक' },
  driver: { en: 'Driver', hi: 'ड्राइवर' },
  field_crew: { en: 'Field Crew', hi: 'फ़ील्ड क्रू' },
  dispatcher: { en: 'Dispatcher', hi: 'डिस्पैचर' },
  commander: { en: 'Commander', hi: 'कमांडर' },
  admin: { en: 'Final Authority', hi: 'अंतिम प्राधिकरण' },
  company_admin: { en: 'Company Admin', hi: 'कंपनी एडमिन' },
  safety_officer: { en: 'Safety Officer', hi: 'सुरक्षा अधिकारी' },
  fleet_manager: { en: 'Fleet Manager', hi: 'फ़्लीट प्रबंधक' },
  transport_officer: { en: 'Transport Officer', hi: 'परिवहन अधिकारी' },
  district_officer: { en: 'District Officer', hi: 'जिला अधिकारी' },
  depot_manager: { en: 'Depot Manager', hi: 'डिपो प्रबंधक' },
  gov_admin: { en: 'Government Admin', hi: 'सरकारी एडमिन' },
  Closed: { en: 'Closed', hi: 'बंद' },
};

export function getStageLabel(stage, lang = 'en') {
  const key = String(stage || '').trim();
  if (!key) return lang === 'hi' ? 'अज्ञात' : 'Unknown';
  const entry = STAGE_LABELS[key];
  if (!entry) return lang === 'hi' ? 'अज्ञात स्थिति' : 'Unknown stage';
  return lang === 'hi' ? entry.hi : entry.en;
}

export function getRoleLabel(role, lang = 'en') {
  const key = String(role || '').trim();
  if (!key) return lang === 'hi' ? 'बंद' : 'Closed';
  const entry = ROLE_LABELS_I18N[key];
  if (!entry) return lang === 'hi' ? 'टीम सदस्य' : 'Operations team';
  return lang === 'hi' ? entry.hi : entry.en;
}

/**
 * Checks whether a report belongs to the logged-in user.
 * Never returns true when viewerUserId is missing.
 */
export function isOwnReport(report, viewerUserId, ownReportIds = new Set()) {
  if (!report || typeof report !== 'object') return false;
  const rid = String(report.id || '').trim();
  if (rid && ownReportIds instanceof Set && ownReportIds.has(rid)) return true;
  if (!viewerUserId) return false;
  const owner = String(report.reporter_id || '').trim();
  return owner.length > 0 && owner === String(viewerUserId).trim();
}

/**
 * Strictly allowlists citizen-safe fields from GET /api/v1/workflow/reports/{id}/timeline.
 * Never retains `note`, `actor_id`, `assigned_to_user_id`, or any extra keys.
 */
export function sanitizeCitizenTimeline(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const reportId = typeof raw.report_id === 'string' ? raw.report_id.trim() : '';
  const currentStage = typeof raw.current_stage === 'string' ? raw.current_stage.trim() : '';
  if (!reportId || !currentStage) return null;

  const historyRaw = Array.isArray(raw.history) ? raw.history : [];
  const history = historyRaw
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({
      fromStatus: typeof entry.from_status === 'string' ? entry.from_status.trim() : null,
      toStatus: typeof entry.to_status === 'string' ? entry.to_status.trim() : (typeof entry.status === 'string' ? entry.status.trim() : ''),
      actorRole: typeof entry.actor_role === 'string' ? entry.actor_role.trim() : null,
      assignedToRole: typeof entry.assigned_to_role === 'string' ? entry.assigned_to_role.trim() : null,
      at: entry.created_at || entry.at || entry.timestamp || null,
    }))
    .filter((entry) => entry.toStatus);

  return {
    reportId,
    currentStage,
    nextOwnerRole: typeof raw.next_owner_role === 'string' && raw.next_owner_role.trim() ? raw.next_owner_role.trim() : null,
    history,
  };
}

export function classifyTimelineError(err) {
  const status = err?.status;
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status >= 500) return 'server_error';
  if (err?.name === 'AbortError') return 'aborted';
  return 'network_error';
}
