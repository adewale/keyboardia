/**
 * Example Sessions for Landing Page
 *
 * Real published sessions displayed on the landing page.
 * These are curated examples that showcase different musical styles.
 *
 * Environment-specific UUIDs:
 * - Production (keyboardia.dev): Original published sessions
 * - Staging (staging.keyboardia.dev): Synced copies with different UUIDs
 * - Local mock API: Dedicated, deterministic fixture sessions
 *
 * @see /specs/LANDING-PAGE.md for full specification
 */

export interface ExampleTrack {
  steps: boolean[];
  pan: number;
}

export interface ExampleSession {
  uuid: string;
  localUuid: string;
  name: string;
  tempo: number;
  tracks: ExampleTrack[];
}

export type ExampleEnvironment = 'production' | 'staging' | 'local';

export interface ExampleRuntime {
  environment: ExampleEnvironment;
  origin: string;
  useMockApi: boolean;
}

export interface ExampleRemixTarget {
  sourceId: string;
  apiBase?: string;
  destinationOrigin?: string;
}

const PRODUCTION_ORIGIN = 'https://keyboardia.dev';
const STAGING_ORIGIN = 'https://staging.keyboardia.dev';

/**
 * Detect current environment based on hostname
 */
function getEnvironment(): ExampleEnvironment {
  if (typeof window === 'undefined') return 'production';
  const hostname = window.location.hostname;
  if (hostname === 'keyboardia.dev' || hostname === 'www.keyboardia.dev') {
    return 'production';
  }
  if (hostname === 'staging.keyboardia.dev') {
    return 'staging';
  }
  // Local dev, preview, or other environments use staging sessions
  return 'local';
}

function getRuntime(): ExampleRuntime {
  return {
    environment: getEnvironment(),
    origin: typeof window === 'undefined' ? PRODUCTION_ORIGIN : window.location.origin,
    useMockApi: import.meta.env.VITE_USE_MOCK_API === '1',
  };
}

/**
 * UUID mapping: production UUID -> staging UUID
 * Staging sessions are synced copies with different UUIDs.
 * Local dev uses staging UUIDs.
 */
const STAGING_UUIDS: Record<string, string> = {
  // Synced on 2026-01-01
  "568f178d-87b2-4113-a157-4b663de664c5": "d2de21b9-6f2d-4fbb-b599-d9f246ce345c", // Shaker Groove
  "5c38321b-0099-4a9f-9635-4bc7340a0b3c": "5c38321b-0099-4a9f-9635-4bc7340a0b3c", // Mellow Goodness (not synced - use prod)
  "dbccf0ef-2b44-4e3f-b4b0-b68000b49e92": "c4df4c6b-5d55-48c9-adbd-805707ecdd00", // Happy House Drone
  "44252151-1e6b-487f-8204-d2ce095b0e4b": "9518e2f5-5999-444d-8c0e-43388b5dc7d3", // Afrobeat
  "ef7e16e3-ccbf-4614-917f-789bedcb5ab1": "446f29e5-7766-4d78-b141-c04bdcc5653b", // Polyrhythm Demo
  "6500c5e5-8a0e-4770-ace0-6f3579e5ef16": "d8253430-d4ee-4ed6-88ec-8161804c8375", // Newscast
  "e508d514-a128-4243-b30b-92dfcd6c0049": "dd66c06f-4c1e-44d0-a21a-cc5ea2052666", // Dreamjangler
  "c888f863-788b-49e3-a718-dec97ec5a59c": "a1e2cdf7-e660-42e6-81fe-886e9b091647", // Kristian remix
  "a269324b-dc0a-4bcd-8cd8-e98c9030767b": "bf7f126f-2648-431c-b17d-3ee0778f936b", // Hi-Hat as Shaker
  "60d91fff-18e2-4389-87f3-7ce65c1ad67d": "db050ac3-fec1-4006-8deb-dcdae0fa21cc", // Garden State
  "2564c14a-b33a-471a-812d-e734d2299712": "6068d2a5-6e77-443c-af37-da3d2fbd46a0", // 808 Trap Beat
  "b94ca868-5d89-4a29-9055-397a7a267ded": "1cecb3d7-53ca-4f65-8a46-fdb5c6f1e767", // Acoustic Groove
  "8e66f0fc-f175-4d7a-b8a8-30a1519163ed": "9f1ded83-cdef-4c14-a5fc-8331d39e4c48", // Upright Bass Funk
  "2d67db66-81bc-4876-b28a-49b372ccc658": "2aac433d-7915-4905-bc65-7bcb0b220a72", // Legato Dreams
  "559d2476-2fa7-49c6-8aab-7e769a0f95cf": "07cde4a8-2c6a-4c1e-b605-b41e879dec2c", // 303 Slide
  "f77c71a7-53ad-4a8d-aaec-f00e1ad6eca0": "c2fb7b70-9641-4297-b398-9e86552859ca", // Smooth Rhodes
  "6fcf648c-a96c-4313-b2e4-289336647ed8": "78cb4949-6667-4a56-9312-d553dad6d8f3", // Vibes & Strings
  "c75ae807-00b5-4874-9d24-b968bf6c0abc": "68436f01-34de-440b-aad7-e2adc3c47e0b", // Orchestral Groove
  "83015acd-c53d-4c53-94ae-3df62e7acef1": "83015acd-c53d-4c53-94ae-3df62e7acef1", // Pentatonic Flow (not synced)
  "dcc33ea4-f42b-4379-9c8e-9eb4d669eb30": "9cc9fd9d-899c-4dec-8f65-1161fa7641d3", // Jazz Exploration
  "ddfa76ad-128f-4d13-ac90-36e2d3e365ff": "bca77978-054f-441b-86b8-4456aac03927", // Minor Key Feels
  "8444f694-0a9a-41f3-815d-b9c6eb518c50": "51d6fb69-afb9-4ac2-bf38-d57bca011ac6", // Holby
};

const PRODUCTION_ONLY_UUIDS = new Set([
  "5c38321b-0099-4a9f-9635-4bc7340a0b3c", // Mellow Goodness
  "83015acd-c53d-4c53-94ae-3df62e7acef1", // Pentatonic Flow
]);

/**
 * Stable IDs owned exclusively by the local mock API. Keeping these separate
 * from staging prevents local development from depending on remote data and
 * makes homepage remix tests deterministic.
 */
const LOCAL_FIXTURE_UUIDS: Record<string, string> = {
  "568f178d-87b2-4113-a157-4b663de664c5": "10000000-0000-4000-8000-000000000001", // Shaker Groove
  "5c38321b-0099-4a9f-9635-4bc7340a0b3c": "10000000-0000-4000-8000-000000000002", // Mellow Goodness
  "dbccf0ef-2b44-4e3f-b4b0-b68000b49e92": "10000000-0000-4000-8000-000000000003", // Happy House Drone
  "44252151-1e6b-487f-8204-d2ce095b0e4b": "10000000-0000-4000-8000-000000000004", // Afrobeat
  "ef7e16e3-ccbf-4614-917f-789bedcb5ab1": "10000000-0000-4000-8000-000000000005", // Polyrhythm Demo
  "6500c5e5-8a0e-4770-ace0-6f3579e5ef16": "10000000-0000-4000-8000-000000000006", // Newscast
  "e508d514-a128-4243-b30b-92dfcd6c0049": "10000000-0000-4000-8000-000000000007", // Dreamjangler
  "c888f863-788b-49e3-a718-dec97ec5a59c": "10000000-0000-4000-8000-000000000008", // Kristian remix
  "a269324b-dc0a-4bcd-8cd8-e98c9030767b": "10000000-0000-4000-8000-000000000009", // Hi-Hat as Shaker
  "60d91fff-18e2-4389-87f3-7ce65c1ad67d": "10000000-0000-4000-8000-000000000010", // Garden State
  "2564c14a-b33a-471a-812d-e734d2299712": "10000000-0000-4000-8000-000000000011", // 808 Trap Beat
  "b94ca868-5d89-4a29-9055-397a7a267ded": "10000000-0000-4000-8000-000000000012", // Acoustic Groove
  "8e66f0fc-f175-4d7a-b8a8-30a1519163ed": "10000000-0000-4000-8000-000000000013", // Upright Bass Funk
  "2d67db66-81bc-4876-b28a-49b372ccc658": "10000000-0000-4000-8000-000000000014", // Legato Dreams
  "559d2476-2fa7-49c6-8aab-7e769a0f95cf": "10000000-0000-4000-8000-000000000015", // 303 Slide
  "f77c71a7-53ad-4a8d-aaec-f00e1ad6eca0": "10000000-0000-4000-8000-000000000016", // Smooth Rhodes
  "6fcf648c-a96c-4313-b2e4-289336647ed8": "10000000-0000-4000-8000-000000000017", // Vibes & Strings
  "c75ae807-00b5-4874-9d24-b968bf6c0abc": "10000000-0000-4000-8000-000000000018", // Orchestral Groove
  "83015acd-c53d-4c53-94ae-3df62e7acef1": "10000000-0000-4000-8000-000000000019", // Pentatonic Flow
  "dcc33ea4-f42b-4379-9c8e-9eb4d669eb30": "10000000-0000-4000-8000-000000000020", // Jazz Exploration
  "ddfa76ad-128f-4d13-ac90-36e2d3e365ff": "10000000-0000-4000-8000-000000000021", // Minor Key Feels
  "8444f694-0a9a-41f3-815d-b9c6eb518c50": "10000000-0000-4000-8000-000000000022", // Holby
};

function getLocalFixtureUuid(remoteUuid: string): string {
  for (const [productionUuid, stagingUuid] of Object.entries(STAGING_UUIDS)) {
    if (remoteUuid === productionUuid || remoteUuid === stagingUuid) {
      return LOCAL_FIXTURE_UUIDS[productionUuid];
    }
  }
  throw new Error(`Missing local example fixture ID for ${remoteUuid}`);
}

/**
 * Get UUID for current environment
 */
function getUuidForEnvironment(productionUuid: string): string {
  const env = getEnvironment();
  if (env === 'production') {
    return productionUuid;
  }
  // Staging and local use staging UUIDs (fallback to production if not mapped)
  return STAGING_UUIDS[productionUuid] || productionUuid;
}

/**
 * Curated example sessions with environment-aware UUIDs.
 * Production uses original UUIDs, staging/local use synced copies.
 */
type ExampleSessionSeed = Omit<ExampleSession, 'tracks' | 'localUuid'> & {
  tracks: Array<Omit<ExampleTrack, 'pan'>>;
};

function withCenteredExamplePans(sessions: ExampleSessionSeed[]): ExampleSession[] {
  return sessions.map(session => ({
    ...session,
    localUuid: getLocalFixtureUuid(session.uuid),
    tracks: session.tracks.map(track => ({ ...track, pan: 0 })),
  }));
}

export const EXAMPLE_SESSIONS: ExampleSession[] = withCenteredExamplePans([
  {
    uuid: getUuidForEnvironment("568f178d-87b2-4113-a157-4b663de664c5"),
    name: "Shaker Groove",
    tempo: 95,
    tracks: [
      {
        steps: [
          true,
          false,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          true,
        ],
      },
      {
        steps: [
          false,
          false,
          true,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          true,
          false,
        ],
      },
      {
        steps: [
          false,
          true,
          false,
          false,
          true,
          false,
          false,
          true,
          false,
          false,
          true,
          false,
          false,
          true,
          false,
          false,
        ],
      },
      {
        steps: [
          true,
          false,
          false,
          true,
          false,
          false,
          true,
          false,
          true,
          false,
          false,
          true,
          false,
          false,
          true,
          false,
        ],
      },
    ],
  },
  {
    uuid: getUuidForEnvironment("5c38321b-0099-4a9f-9635-4bc7340a0b3c"),
    name: "Mellow Goodness",
    tempo: 96,
    tracks: [
      {
        steps: [
          false,
          false,
          false,
          true,
          false,
          false,
          true,
          false,
          false,
          false,
          true,
          false,
          true,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          true,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          true,
          false,
          true,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          false,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          false,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
        ],
      },
    ],
  },
  {
    uuid: getUuidForEnvironment("dbccf0ef-2b44-4e3f-b4b0-b68000b49e92"),
    name: "Happy House Drone",
    tempo: 120,
    tracks: [
      {
        steps: [
          false,
          true,
          false,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          false,
          true,
        ],
      },
      {
        steps: [
          true,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          true,
          true,
          false,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          true,
          true,
        ],
      },
      {
        steps: [
          false,
          true,
          false,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          false,
          true,
        ],
      },
    ],
  },
  {
    uuid: getUuidForEnvironment("44252151-1e6b-487f-8204-d2ce095b0e4b"),
    name: "Afrobeat",
    tempo: 110,
    tracks: [
      {
        steps: [
          false,
          true,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          true,
          false,
          false,
          true,
          false,
          true,
          true,
          true,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          true,
          true,
          true,
          true,
          false,
          true,
          true,
          true,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          true,
          false,
          false,
          true,
          false,
          true,
          false,
          false,
          true,
          false,
          false,
          true,
          false,
          false,
          true,
          false,
        ],
      },
    ],
  },
  {
    uuid: getUuidForEnvironment("ef7e16e3-ccbf-4614-917f-789bedcb5ab1"),
    name: "Polyrhythm Demo",
    tempo: 120,
    tracks: [
      {
        steps: [
          true,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          true,
          false,
          true,
          false,
          true,
          false,
          true,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          false,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          false,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
        ],
      },
    ],
  },
  {
    uuid: getUuidForEnvironment("6500c5e5-8a0e-4770-ace0-6f3579e5ef16"),
    name: "Newscast",
    tempo: 104,
    tracks: [
      {
        steps: [
          true,
          true,
          true,
          false,
          true,
          false,
          true,
          false,
          true,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          false,
          false,
          false,
          false,
          true,
          false,
          false,
          true,
          false,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          true,
          false,
          true,
          false,
          true,
          false,
          true,
          false,
          true,
          false,
          true,
          false,
          true,
          false,
          true,
          false,
        ],
      },
      {
        steps: [
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          false,
          false,
          false,
        ],
      },
    ],
  },
  {
    uuid: getUuidForEnvironment("e508d514-a128-4243-b30b-92dfcd6c0049"),
    name: "Dreamjangler",
    tempo: 120,
    tracks: [
      {
        steps: [
          true,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          true,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          false,
          false,
          true,
          false,
          true,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          false,
          false,
          false,
          true,
          false,
          true,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
        ],
      },
    ],
  },
  {
    uuid: getUuidForEnvironment("c888f863-788b-49e3-a718-dec97ec5a59c"),
    name: "Kristian (remixed without permission)",
    tempo: 120,
    tracks: [
      {
        steps: [
          true,
          false,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          true,
        ],
      },
      {
        steps: [
          true,
          false,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          false,
          false,
          true,
          false,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          true,
          true,
          false,
          false,
          false,
          true,
          true,
          false,
          false,
          false,
          false,
          true,
          true,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          false,
          true,
          true,
          false,
          false,
          false,
          true,
          true,
          false,
          false,
          false,
          false,
          true,
          true,
          false,
          false,
        ],
      },
    ],
  },
  {
    uuid: getUuidForEnvironment("a269324b-dc0a-4bcd-8cd8-e98c9030767b"),
    name: "Hi-Hat as Shaker",
    tempo: 120,
    tracks: [
      {
        steps: [
          true,
          false,
          false,
          true,
          false,
          false,
          false,
          true,
          false,
          false,
          true,
          true,
          false,
          false,
          true,
          false,
        ],
      },
      {
        steps: [
          false,
          true,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
        ],
      },
    ],
  },
  {
    uuid: getUuidForEnvironment("60d91fff-18e2-4389-87f3-7ce65c1ad67d"),
    name: "Garden State",
    tempo: 120,
    tracks: [
      {
        steps: [
          false,
          false,
          false,
          false,
          false,
          true,
          true,
          true,
          true,
          true,
          true,
          true,
          true,
          true,
          true,
          true,
        ],
      },
      {
        steps: [
          true,
          false,
          true,
          true,
          false,
          true,
          true,
          false,
          false,
          true,
          true,
          true,
          false,
          false,
          false,
          false,
        ],
      },
      {
        steps: [
          false,
          false,
          false,
          false,
          false,
          true,
          true,
          true,
          true,
          true,
          true,
          true,
          true,
          true,
          true,
          true,
        ],
      },
      {
        steps: [
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
        ],
      },
    ],
  },
  // Phase 29A: Sampled Instruments demos
  {
    uuid: getUuidForEnvironment("2564c14a-b33a-471a-812d-e734d2299712"),
    name: "808 Trap Beat",
    tempo: 140,
    tracks: [
      { steps: [true, false, false, false, false, false, false, false, true, false, false, false, false, false, true, false] },
      { steps: [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false] },
      { steps: [true, false, true, false, true, false, true, false, true, false, true, false, true, false, true, true] },
      { steps: [false, false, false, false, false, false, false, true, false, false, false, false, false, false, false, false] },
    ],
  },
  {
    uuid: getUuidForEnvironment("b94ca868-5d89-4a29-9055-397a7a267ded"),
    name: "Acoustic Groove",
    tempo: 100,
    tracks: [
      { steps: [true, false, false, false, false, false, true, false, false, false, true, false, false, false, false, false] },
      { steps: [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false] },
      { steps: [true, false, true, false, true, false, true, false, true, false, true, false, true, false, true, false] },
      { steps: [false, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false] },
    ],
  },
  {
    uuid: getUuidForEnvironment("8e66f0fc-f175-4d7a-b8a8-30a1519163ed"),
    name: "Upright Bass Funk",
    tempo: 105,
    tracks: [
      { steps: [true, false, false, false, false, false, true, false, true, false, false, false, false, false, false, false] },
      { steps: [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false] },
      { steps: [true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true] },
      { steps: [true, false, false, true, false, false, true, false, false, false, true, false, true, false, false, false] },
    ],
  },
  // Phase 29B: Tied Notes demos
  {
    uuid: getUuidForEnvironment("2d67db66-81bc-4876-b28a-49b372ccc658"),
    name: "Legato Dreams",
    tempo: 85,
    tracks: [
      { steps: [true, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false] },
      { steps: [true, false, false, false, true, false, false, false, true, false, false, false, true, false, false, false] },
      { steps: [true, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false] },
      { steps: [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false] },
    ],
  },
  {
    uuid: getUuidForEnvironment("559d2476-2fa7-49c6-8aab-7e769a0f95cf"),
    name: "303 Slide",
    tempo: 130,
    tracks: [
      { steps: [true, false, true, false, true, false, false, true, true, false, true, false, true, false, true, false] },
      { steps: [true, false, false, false, true, false, false, false, true, false, false, false, true, false, false, false] },
      { steps: [true, false, true, false, true, false, true, false, true, false, true, false, true, false, true, false] },
      { steps: [false, false, false, false, false, false, false, true, false, false, false, false, false, false, false, true] },
    ],
  },
  {
    uuid: getUuidForEnvironment("f77c71a7-53ad-4a8d-aaec-f00e1ad6eca0"),
    name: "Smooth Rhodes",
    tempo: 92,
    tracks: [
      { steps: [true, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false] },
      { steps: [true, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false] },
      { steps: [true, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false] },
      { steps: [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, true] },
    ],
  },
  // Phase 29C: Expressive Samples demos
  {
    uuid: getUuidForEnvironment("6fcf648c-a96c-4313-b2e4-289336647ed8"),
    name: "Vibes & Strings",
    tempo: 75,
    tracks: [
      { steps: [true, false, false, false, true, false, false, false, true, false, false, false, false, false, true, false] },
      { steps: [true, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false] },
      { steps: [true, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false] },
      { steps: [false, false, true, false, false, false, true, false, false, false, true, false, false, false, true, false] },
    ],
  },
  {
    uuid: getUuidForEnvironment("c75ae807-00b5-4874-9d24-b968bf6c0abc"),
    name: "Orchestral Groove",
    tempo: 95,
    tracks: [
      { steps: [true, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false] },
      { steps: [true, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false] },
      { steps: [true, false, false, false, false, false, true, false, false, false, true, false, false, false, false, false] },
      { steps: [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false] },
    ],
  },
  // Phase 29E: Key Assistant demos (scale lock + scale sidebar)
  {
    uuid: getUuidForEnvironment("83015acd-c53d-4c53-94ae-3df62e7acef1"),
    name: "Pentatonic Flow",
    tempo: 100,
    tracks: [
      { steps: [true, false, false, true, false, false, true, false, false, true, false, false, true, false, false, false] },
      { steps: [true, false, false, false, true, false, false, false, true, false, false, false, true, false, false, false] },
      { steps: [true, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false] },
      { steps: [true, false, false, false, true, false, false, false, true, false, false, false, true, false, false, false] },
    ],
  },
  {
    uuid: getUuidForEnvironment("dcc33ea4-f42b-4379-9c8e-9eb4d669eb30"),
    name: "Jazz Exploration",
    tempo: 88,
    tracks: [
      { steps: [true, false, false, false, false, false, true, false, false, false, true, false, false, false, false, false] },
      { steps: [true, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false] },
      { steps: [true, false, false, false, true, false, false, false, true, false, false, false, true, false, false, false] },
      { steps: [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false] },
    ],
  },
  {
    uuid: getUuidForEnvironment("ddfa76ad-128f-4d13-ac90-36e2d3e365ff"),
    name: "Minor Key Feels",
    tempo: 75,
    tracks: [
      { steps: [true, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false] },
      { steps: [false, false, false, false, true, false, false, false, false, false, false, false, false, false, true, false] },
      { steps: [true, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false] },
      { steps: [true, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false] },
    ],
  },
  {
    uuid: getUuidForEnvironment("8444f694-0a9a-41f3-815d-b9c6eb518c50"),
    name: "Holby",
    tempo: 120,
    tracks: [
      { steps: [false, false, true, false, false, false, false, false, false, true, false, false, false, false, true, true] },
      { steps: [false, false, false, true, false, false, false, true, false, true, true, false, false, false, false, false] },
      { steps: [false, false, false, false, false, false, true, false, false, false, false, true, true, false, true, true] },
      { steps: [false, false, true, false, true, false, true, false, false, true, true, true, true, false, false, false] },
    ],
  },
]);

/**
 * Resolve the source session for a remix. The local mock API exposes dedicated
 * fixtures, while deployed environments use their own curated session IDs.
 */
export function getExampleRemixTarget(
  example: ExampleSession,
  runtime: ExampleRuntime = getRuntime(),
): ExampleRemixTarget {
  if (runtime.environment === 'local' && runtime.useMockApi) {
    return { sourceId: example.localUuid };
  }

  const destinationOrigin = runtime.environment === 'production'
    ? runtime.origin
    : PRODUCTION_ONLY_UUIDS.has(example.uuid)
      ? PRODUCTION_ORIGIN
      : runtime.environment === 'local'
        ? STAGING_ORIGIN
        : runtime.origin;

  return destinationOrigin === runtime.origin
    ? { sourceId: example.uuid }
    : {
        sourceId: example.uuid,
        apiBase: `${destinationOrigin}/api/sessions`,
        destinationOrigin,
      };
}

/**
 * Resolve an example link for the active deployment. Local mock builds open
 * their dedicated fixtures; other local/preview builds link to staging
 * because they do not share its KV or Durable Objects.
 *
 * NOTE: `getEnvironment()` returns 'local' for every host that is not
 * keyboardia.dev or staging.keyboardia.dev — that includes preview deployments
 * such as *.workers.dev. Those hosts therefore send example clicks off-origin
 * to staging, which is deliberate: they have no session data of their own, so
 * a same-origin link would 404.
 */
export function getExampleHref(example: ExampleSession): string {
  const runtime = getRuntime();
  const target = getExampleRemixTarget(example, runtime);
  return target.destinationOrigin
    ? `${target.destinationOrigin}/s/${target.sourceId}`
    : `/s/${target.sourceId}`;
}
