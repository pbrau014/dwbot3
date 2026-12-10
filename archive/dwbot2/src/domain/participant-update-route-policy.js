export const ACTIVE_PARTICIPANT_UPDATE_METHODS = Object.freeze(['signed_update', 'live_gateway']);

export const HELD_PARTICIPANT_ROUTE_ANSWER_IDS = Object.freeze([
  'participant_connection_mode',
  'live_viewer_deployment_plan',
  'direct_forwarding_method',
  'direct_endpoint_plan',
  'direct_router_model',
  'direct_router_admin_access',
  'direct_public_route_status',
  'direct_router_admin_address',
  'direct_public_hostname',
  'direct_router_setup_progress',
  'managed_tunnel_provider',
  'tunnel_privacy_and_cost_acknowledgement',
  'cloudflare_tunnel_id',
  'tunnel_provider_setup_progress',
  'tunnel_account_and_limits_plan',
]);

export function activeParticipantUpdateMethods(answers = {}) {
  const selected = answers?.participant_viewer_sync_methods;
  if (!Array.isArray(selected)) return Object.freeze([]);
  return Object.freeze([...new Set(selected
    .map((item) => item?.choiceId)
    .filter((id) => ACTIVE_PARTICIPANT_UPDATE_METHODS.includes(id)))]);
}

export function hasHeldParticipantRouteAnswers(answers = {}) {
  const selected = answers?.participant_viewer_sync_methods;
  if (Array.isArray(selected) && selected.some((item) => !ACTIVE_PARTICIPANT_UPDATE_METHODS.includes(item?.choiceId))) return true;
  return false;
}

export function buildSignedUpdateRouteMigration(answers = {}, { formats = [], publishLocation = 'public_information_channel' } = {}) {
  const next = { ...answers };
  for (const id of HELD_PARTICIPANT_ROUTE_ANSWER_IDS) delete next[id];
  // Old deployment/hosting notes describe a route that is being retired. The
  // prior revision remains in history; require current notes to be re-entered.
  delete next.viewer_deployment_plan;
  delete next.viewer_hosting_details;

  if (answers?.wants_participant_viewer?.choiceId === 'yes') {
    const selectedFormats = [...new Set(formats.filter((id) => ['signed_file', 'signed_text'].includes(id)))];
    if (!selectedFormats.length) throw new Error('Choose at least one signed update format before applying this route.');
    if (!['public_information_channel', 'admin_download_manual_share'].includes(publishLocation)) {
      throw new Error('Choose a valid signed update sharing location.');
    }
    next.participant_viewer_sync_methods = [{ choiceId: 'signed_update' }];
    next.signed_update_formats = selectedFormats.map((choiceId) => ({ choiceId }));
    next.signed_update_publish_location = { choiceId: publishLocation };
  } else {
    delete next.participant_viewer_sync_methods;
    delete next.signed_update_formats;
    delete next.signed_update_publish_location;
  }

  return next;
}
