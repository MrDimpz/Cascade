export type StoreCategory = 'marble' | 'trail' | 'finish';

export type ItemRarity = 'Starter' | 'Rare' | 'Epic' | 'Legendary' | 'Mythic' | 'Exclusive';

export interface MarbleStoreItem {
  id: string;
  key: string; // e.g. 'marble:mp_emerald', 'trail:gold_dust'
  category: StoreCategory;
  name: string;
  subtitle: string;
  rarity: ItemRarity;
  price: number; // Fuse Coins
  previewGradient: string;
  accentColor: string;
  badge?: string;
}

export interface PlayerMarbleLoadout {
  marble: string;
  trail: string;
  finish: string;
}

export const DEFAULT_LOADOUT: PlayerMarbleLoadout = {
  marble: 'standard',
  trail: 'none',
  finish: 'classic',
};

export const STARTING_FUSE_COINS = 350;

export const MARBLE_STORE_CATALOG: ReadonlyArray<MarbleStoreItem> = [
  // ===== MARBLE SHELLS =====
  {
    id: 'standard',
    key: 'marble:standard',
    category: 'marble',
    name: 'Classic Cascade',
    subtitle: 'Polished studio glass matched to your team colour.',
    rarity: 'Starter',
    price: 0,
    previewGradient: 'radial-gradient(circle at 32% 30%, #6ee7b7, #15803d 58%, #062819)',
    accentColor: '#15803d',
  },
  {
    id: 'chrome',
    key: 'marble:chrome',
    category: 'marble',
    name: 'Liquid Chrome',
    subtitle: 'Mirror-finish titanium sphere with crisp specular reflections.',
    rarity: 'Rare',
    price: 150,
    previewGradient: 'linear-gradient(135deg, #ffffff, #94a3b8 48%, #475569)',
    accentColor: '#e2e8f0',
    badge: 'SUB',
  },
  {
    id: 'frost',
    key: 'marble:frost',
    category: 'marble',
    name: 'Glacier Crystal',
    subtitle: 'Faceted translucent frost core leaving chilly ice glints.',
    rarity: 'Rare',
    price: 250,
    previewGradient: 'radial-gradient(circle at 32% 28%, #f0f9ff, #38bdf8 55%, #0369a1)',
    accentColor: '#38bdf8',
    badge: 'ICE',
  },
  {
    id: 'plasma',
    key: 'marble:plasma',
    category: 'marble',
    name: 'Cyber Plasma',
    subtitle: 'Arc-charged dark core pulsing with teal and violet energy.',
    rarity: 'Epic',
    price: 350,
    previewGradient: 'radial-gradient(circle at 32% 28%, #5eead4, #7c3aed 55%, #090d1e)',
    accentColor: '#2dd4bf',
    badge: 'PULSE',
  },
  {
    id: 'lava',
    key: 'marble:lava',
    category: 'marble',
    name: 'Magma Core',
    subtitle: 'Volcanic basalt shell fractured with glowing molten veins.',
    rarity: 'Epic',
    price: 450,
    previewGradient: 'radial-gradient(circle at 35% 30%, #fde047, #ff4d00 52%, #240c0a)',
    accentColor: '#f97316',
    badge: 'FIRE',
  },
  {
    id: 'mp_emerald',
    key: 'marble:mp_emerald',
    category: 'marble',
    name: 'Missing Piece Crown',
    subtitle: 'Signature emerald & champagne gold filigree exclusive to MP-WebApp.',
    rarity: 'Exclusive',
    price: 500,
    previewGradient: 'radial-gradient(circle at 32% 28%, #f6c915, #15803d 52%, #061710)',
    accentColor: '#f6c915',
    badge: 'MP',
  },
  {
    id: 'rainbow',
    key: 'marble:rainbow',
    category: 'marble',
    name: 'Prism VIP',
    subtitle: 'Iridescent chromatic sheen shifting continuously down the track.',
    rarity: 'Epic',
    price: 600,
    previewGradient: 'linear-gradient(135deg, #ff3b7f, #f6c915 32%, #22c55e 58%, #38bdf8 80%, #8b5cf6)',
    accentColor: '#f472b6',
    badge: 'VIP',
  },
  {
    id: 'gold',
    key: 'marble:gold',
    category: 'marble',
    name: '24K Royal Gold',
    subtitle: 'Solid bullion marble with brushed metallic sheen and gold glint.',
    rarity: 'Legendary',
    price: 850,
    previewGradient: 'radial-gradient(circle at 32% 28%, #fef9c3, #f6c915 48%, #92400e)',
    accentColor: '#f6c915',
    badge: 'GOLD',
  },
  {
    id: 'obsidian',
    key: 'marble:obsidian',
    category: 'marble',
    name: 'Obsidian Kintsugi',
    subtitle: 'Midnight volcanic glass lacquered with 24K kintsugi seams.',
    rarity: 'Legendary',
    price: 950,
    previewGradient: 'radial-gradient(circle at 34% 30%, #f6c915, #1e1b2e 38%, #09090b)',
    accentColor: '#e6be5a',
    badge: 'VOID',
  },
  {
    id: 'galaxy',
    key: 'marble:galaxy',
    category: 'marble',
    name: 'Universe Galaxy',
    subtitle: 'Deep nebula swirl packed with starlight and cosmic aura.',
    rarity: 'Mythic',
    price: 1200,
    previewGradient: 'radial-gradient(circle at 34% 30%, #e879f9, #4c1d95 52%, #09061a)',
    accentColor: '#c084fc',
    badge: 'GALAXY',
  },

  // ===== PARTICLE TRAILS =====
  {
    id: 'none',
    key: 'trail:none',
    category: 'trail',
    name: 'Clean Glass Wake',
    subtitle: 'Minimal aerodynamic slipstream with zero extra sparks.',
    rarity: 'Starter',
    price: 0,
    previewGradient: 'linear-gradient(90deg, rgba(255,255,255,0.12), rgba(255,255,255,0.45))',
    accentColor: '#94a3b8',
  },
  {
    id: 'emerald_sparks',
    key: 'trail:emerald_sparks',
    category: 'trail',
    name: 'Emerald Sparks',
    subtitle: 'Crisp Missing Piece forest-emerald ember stream.',
    rarity: 'Rare',
    price: 120,
    previewGradient: 'linear-gradient(90deg, #061710, #15803d 55%, #34d399)',
    accentColor: '#34d399',
  },
  {
    id: 'gold_dust',
    key: 'trail:gold_dust',
    category: 'trail',
    name: 'Champagne Gold Dust',
    subtitle: 'Glittering champagne-gold confetti dust trailing behind.',
    rarity: 'Rare',
    price: 220,
    previewGradient: 'linear-gradient(90deg, #451a03, #d97706 50%, #f6c915)',
    accentColor: '#f6c915',
  },
  {
    id: 'frost_shards',
    key: 'trail:frost_shards',
    category: 'trail',
    name: 'Frost Shards',
    subtitle: 'Crystalline cyan ice crystals shimmering in your wake.',
    rarity: 'Rare',
    price: 260,
    previewGradient: 'linear-gradient(90deg, #082f49, #0284c7 55%, #bae6fd)',
    accentColor: '#38bdf8',
  },
  {
    id: 'magma_embers',
    key: 'trail:magma_embers',
    category: 'trail',
    name: 'Magma Embers',
    subtitle: 'Blazing volcanic sparks radiating down the half-pipe.',
    rarity: 'Epic',
    price: 340,
    previewGradient: 'linear-gradient(90deg, #450a0a, #ea580c 55%, #fde047)',
    accentColor: '#fb923c',
  },
  {
    id: 'plasma_arcs',
    key: 'trail:plasma_arcs',
    category: 'trail',
    name: 'Plasma Arcs',
    subtitle: 'High-voltage cyan and magenta plasma discharges.',
    rarity: 'Epic',
    price: 420,
    previewGradient: 'linear-gradient(90deg, #1e1b4b, #7c3aed 55%, #00f5d4)',
    accentColor: '#00f5d4',
  },
  {
    id: 'prism_comet',
    key: 'trail:prism_comet',
    category: 'trail',
    name: 'Prism Comet',
    subtitle: 'Full-spectrum rainbow comet ribbon visible across the track.',
    rarity: 'Legendary',
    price: 650,
    previewGradient: 'linear-gradient(90deg, #ff3b7f, #f6c915, #22c55e, #38bdf8, #a855f7)',
    accentColor: '#f472b6',
  },
  {
    id: 'cosmic_stardust',
    key: 'trail:cosmic_stardust',
    category: 'trail',
    name: 'Cosmic Stardust',
    subtitle: 'Dense violet-gold stardust wake fit for champions.',
    rarity: 'Mythic',
    price: 900,
    previewGradient: 'linear-gradient(90deg, #09061a, #6d28d9 50%, #e879f9)',
    accentColor: '#e879f9',
  },

  // ===== FINISH CELEBRATIONS =====
  {
    id: 'classic',
    key: 'finish:classic',
    category: 'finish',
    name: 'Classic Confetti',
    subtitle: 'Crisp gold & white victory burst at the finish arch.',
    rarity: 'Starter',
    price: 0,
    previewGradient: 'linear-gradient(135deg, #f6c915, #ffffff)',
    accentColor: '#f6c915',
  },
  {
    id: 'emerald_burst',
    key: 'finish:emerald_burst',
    category: 'finish',
    name: 'Emerald Crown Burst',
    subtitle: 'Double wave of Missing Piece emerald and champagne sparks.',
    rarity: 'Rare',
    price: 300,
    previewGradient: 'linear-gradient(135deg, #15803d, #34d399 50%, #f6c915)',
    accentColor: '#34d399',
  },
  {
    id: 'gold_fountain',
    key: 'finish:gold_fountain',
    category: 'finish',
    name: 'Gold Coin Fountain',
    subtitle: 'High-velocity shower of 24K gold coins upon crossing 1st.',
    rarity: 'Epic',
    price: 450,
    previewGradient: 'linear-gradient(135deg, #b45309, #f6c915 55%, #fef9c3)',
    accentColor: '#f6c915',
  },
  {
    id: 'magma_eruption',
    key: 'finish:magma_eruption',
    category: 'finish',
    name: 'Magma Eruption',
    subtitle: 'Explosive crimson and amber volcanic plume at the finish line.',
    rarity: 'Epic',
    price: 550,
    previewGradient: 'linear-gradient(135deg, #7f1d1d, #f97316 55%, #fde047)',
    accentColor: '#f97316',
  },
  {
    id: 'supernova',
    key: 'finish:supernova',
    category: 'finish',
    name: 'Supernova Finale',
    subtitle: 'Massive violet-cyan starlight shockwave lighting up the gantry.',
    rarity: 'Mythic',
    price: 800,
    previewGradient: 'linear-gradient(135deg, #3b0764, #c084fc 50%, #38bdf8)',
    accentColor: '#c084fc',
  },
];

export const STORE_ITEM_BY_KEY = new Map<string, MarbleStoreItem>(
  MARBLE_STORE_CATALOG.map((item) => [item.key, item]),
);

export const STARTER_KEYS: ReadonlyArray<string> = MARBLE_STORE_CATALOG.filter(
  (i) => i.price === 0,
).map((i) => i.key);

export function sanitizeLoadout(raw: unknown): PlayerMarbleLoadout {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_LOADOUT };
  }
  const rec = raw as Record<string, unknown>;
  const marble =
    typeof rec.marble === 'string' && STORE_ITEM_BY_KEY.has(`marble:${rec.marble}`)
      ? rec.marble
      : DEFAULT_LOADOUT.marble;
  const trail =
    typeof rec.trail === 'string' && STORE_ITEM_BY_KEY.has(`trail:${rec.trail}`)
      ? rec.trail
      : DEFAULT_LOADOUT.trail;
  const finish =
    typeof rec.finish === 'string' && STORE_ITEM_BY_KEY.has(`finish:${rec.finish}`)
      ? rec.finish
      : DEFAULT_LOADOUT.finish;
  return { marble, trail, finish };
}
