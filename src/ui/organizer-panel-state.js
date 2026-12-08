const SECTION_KEY = /^[a-z][a-z0-9_-]{0,40}$/;

function getStorage(name) {
  try { return globalThis[name] || null; } catch { return null; }
}

function parseSections(value, allowedSections) {
  try {
    const parsed = JSON.parse(value || '[]');
    if (!Array.isArray(parsed)) return null;
    return [...new Set(parsed.filter((item) => typeof item === 'string' && SECTION_KEY.test(item) && allowedSections.has(item)))];
  } catch { return null; }
}

export function readOrganizerPanelState(storageKey, sectionNames, {
  localStorage = getStorage('localStorage'), sessionStorage = getStorage('sessionStorage'),
} = {}) {
  if (typeof storageKey !== 'string' || !/^dwbot-[a-z0-9-]{1,60}-sections$/.test(storageKey) || !Array.isArray(sectionNames)) return new Set();
  const allowedSections = new Set(sectionNames.filter((item) => typeof item === 'string' && SECTION_KEY.test(item)));
  try {
    const value = localStorage?.getItem(storageKey);
    if (typeof value === 'string') {
      const stored = parseSections(value, allowedSections);
      if (stored !== null) return new Set(stored);
    }
  } catch {}
  try {
    const stored = parseSections(sessionStorage?.getItem(storageKey), allowedSections);
    if (stored !== null) {
      try { localStorage?.setItem(storageKey, JSON.stringify(stored)); } catch {}
      return new Set(stored);
    }
  } catch {}
  return new Set();
}

export function writeOrganizerPanelState(storageKey, sections, {
  localStorage = getStorage('localStorage'), sessionStorage = getStorage('sessionStorage'),
} = {}) {
  if (typeof storageKey !== 'string' || !/^dwbot-[a-z0-9-]{1,60}-sections$/.test(storageKey) || !(sections instanceof Set)) return false;
  const values = [...sections].filter((item) => typeof item === 'string' && SECTION_KEY.test(item)).slice(0, 30);
  const serialized = JSON.stringify(values);
  try { if (typeof localStorage?.setItem === 'function') { localStorage.setItem(storageKey, serialized); return true; } } catch {}
  try { if (typeof sessionStorage?.setItem === 'function') { sessionStorage.setItem(storageKey, serialized); return true; } } catch {}
  return false;
}
