export const COMMUNICATION_MODES = Object.freeze(['hybrid', 'tunnel', 'discord', 'offline']);

export function communicationPolicy(mode) {
  if (!COMMUNICATION_MODES.includes(mode)) throw new RangeError('Invalid communication mode');
  return Object.freeze({
    mode, discord: mode === 'hybrid' || mode === 'discord',
    tunnel: mode === 'hybrid' || mode === 'tunnel',
    offline: mode === 'offline',
  });
}

// Only durable configuration is evidence of intent. Do not probe connections here.
export function detectCommunicationMode({ saved, discord, tunnel, existing }) {
  if (saved !== undefined) return communicationPolicy(saved);
  if (discord && tunnel) return communicationPolicy('hybrid');
  if (discord) return communicationPolicy('discord');
  if (tunnel) return communicationPolicy('tunnel');
  return communicationPolicy(existing ? 'offline' : 'hybrid');
}
