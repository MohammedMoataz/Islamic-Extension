// Hadith API wrappers + Hadith of the Day picker.
//
// Two hosts serve the same data (the sutanlab/hadith-api collections) and have
// taken turns being down: hadis-api-id.vercel.app 404'd in May 2026, and
// api.hadith.gading.dev has failed its TLS handshake since Dec 2026. We try
// hadis-api-id first and fall back to gading, so one host going dark no
// longer breaks the hadith page, the popup's Hadith of the Day card or the
// daily hadith notification.

import { cacheGet, cacheSet } from "./cache.js";
import { HADITH_BOOKS } from "./settings.js";
import { localDateKey } from "./utility.js";
import { withRetry } from "./retry.js";

const PAGE_TTL = 7 * 24 * 60 * 60 * 1000; // 7 days
const PAGE_SIZE = 300;                    // hadiths per network call
export const UI_PAGE_SIZE = 20;           // hadiths shown at a time in the browser UI

// Each source builds the URL for one 300-hadith page and turns its response
// into { name, available, hadiths: [{ number, arab, id }] }.
export const HADITH_SOURCES = [
    {
        // GET /hadith/{book}?page=N&limit=300
        //   -> { name, slug, total, pagination, items: [{ number, arab, id }] }
        name: "hadis-api-id",
        url: (book, networkPage) =>
            `https://hadis-api-id.vercel.app/hadith/${encodeURIComponent(book)}` +
            `?page=${networkPage}&limit=${PAGE_SIZE}`,
        parse: (json) => ({
            name: json?.name,
            available: json?.total ?? json?.pagination?.totalItems,
            hadiths: json?.items
        })
    },
    {
        // GET /books/{book}?range=START-END (1-based, inclusive)
        //   -> { data: { name, available, requested, hadiths: [{ number, arab, id }] } }
        name: "gading",
        url: (book, networkPage) =>
            `https://api.hadith.gading.dev/books/${encodeURIComponent(book)}` +
            `?range=${(networkPage - 1) * PAGE_SIZE + 1}-${networkPage * PAGE_SIZE}`,
        parse: (json) => {
            const data = json?.data ?? json;
            return { name: data?.name, available: data?.available, hadiths: data?.hadiths };
        }
    }
];

// Fetch one 300-hadith page, from the first source that answers, and cache it.
//   Returns: { number, name, available, requested, hadiths: [{ number, arab, id }] }
export async function fetchHadithPage(book, networkPage) {
    // Key kept from the gading-only version so pages users already cached
    // still serve them, fresh or stale, while a source is down.
    const key = `hadith:gading:${book}:${networkPage}`;
    const cached = await cacheGet(key);
    if (cached && Array.isArray(cached.hadiths)) return cached;

    let lastErr = null;
    for (const source of HADITH_SOURCES) {
        try {
            const normalised = await withRetry(() => fetchFromSource(source, book, networkPage));
            await cacheSet(key, normalised, PAGE_TTL);
            return normalised;
        } catch (err) {
            console.warn(`hadith: ${source.name} failed for ${book} p.${networkPage}:`, err?.message ?? err);
            lastErr = err;
        }
    }

    const stale = await cacheGet(key, { staleOk: true });
    if (stale && Array.isArray(stale.hadiths)) return stale;
    throw lastErr ?? new Error(`Hadith ${book} p.${networkPage} failed`);
}

async function fetchFromSource(source, book, networkPage) {
    const res = await fetch(source.url(book, networkPage));
    if (!res.ok) throw new Error(`Hadith ${book} p.${networkPage} failed: ${res.status}`);
    const { name, available, hadiths } = source.parse(await res.json());
    if (!Array.isArray(hadiths)) throw new Error("Malformed hadith response");
    return {
        number: null,
        name: name ?? bookTitle(book),
        available: available ?? null,
        requested: hadiths.length,
        hadiths: hadiths.map((h) => ({
            number: Number(h.number ?? 0),
            arab:   String(h.arab ?? ""),
            id:     String(h.id ?? "")
        }))
    };
}

// Fetch a specific hadith by its 1-based number across the whole collection.
export async function fetchHadithByNumber(book, n) {
    const networkPage = Math.ceil(n / PAGE_SIZE);
    const slot = (n - 1) % PAGE_SIZE;
    const page = await fetchHadithPage(book, networkPage);
    const candidate = page.hadiths[slot];
    if (candidate?.number === n) return candidate;
    // Some collections aren't perfectly contiguous; do a linear scan as fallback.
    return page.hadiths.find((h) => h.number === n) ?? candidate ?? null;
}

// Deterministic "hadith of the day" — same hadith for the whole local day.
export async function dailyHadith(book, date = new Date()) {
    const total = bookTotal(book);
    const dateKey = localDateKey(date);
    const n = (djb2(dateKey) % total) + 1;
    const hadith = await fetchHadithByNumber(book, n);
    return { hadith, number: n, book, dateKey };
}

export function bookTotal(book) {
    return HADITH_BOOKS.find((b) => b.slug === book)?.total ?? 1000;
}

export function bookTitle(book) {
    return HADITH_BOOKS.find((b) => b.slug === book)?.name ?? book;
}

// Bernstein djb2 — stable, locale-independent, fits in 32 bits.
function djb2(str) {
    let h = 5381;
    for (let i = 0; i < str.length; i++) {
        h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    }
    return Math.abs(h);
}
