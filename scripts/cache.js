// Tiny TTL cache backed by chrome.storage.local.

export async function cacheGet(key, { staleOk = false } = {}) {
    const all = await chrome.storage.local.get(key);
    const entry = all[key];
    if (!entry) return null;
    // An expired entry reads as a miss, but it is kept: when the refetch then
    // fails, callers fall back to it with { staleOk: true }. Deleting it here
    // left that fallback with nothing to return. cacheSet overwrites it on
    // the next successful fetch.
    if (!staleOk && entry.expiresAt && entry.expiresAt < Date.now()) {
        return null;
    }
    return entry.value;
}

export async function cacheSet(key, value, ttlMs) {
    await chrome.storage.local.set({
        [key]: {
            value,
            expiresAt: ttlMs ? Date.now() + ttlMs : null
        }
    });
}
