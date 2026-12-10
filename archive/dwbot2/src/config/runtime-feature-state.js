// Current DWBOT decision: screenshots may be retained only as evidence artifacts.
// Image recognition and every OCR reader/provider are on indefinite hold.
export const IMAGE_PROCESSING_HOLD = true;
export const OCR_SPACE_ENABLED = false;
export const LOCAL_MAP_MODE_OCR_ENABLED = false;
export const REPLAY_SCORE_EXTRACTION_ENABLED = false;

export function assertImageProcessingAvailable(operation = 'image processing', { held = IMAGE_PROCESSING_HOLD } = {}) {
  if (!held) return;
  throw Object.assign(new Error('Image recognition and OCR are on indefinite hold; screenshots may be retained only as supporting evidence.'), {
    code: 'image_processing_on_hold',
    operation,
  });
}
// The owner-local read-only gateway is available when the organizer configures
// and confirms a route. The service binds only to loopback by default and does
// not expose participant data to the network until the route checks pass.
export const PARTICIPANT_LIVE_GATEWAY_ENABLED = true;
