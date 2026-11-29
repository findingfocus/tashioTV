// Vocabulary pulled directly from the findingfocus/tashio Lua codebase
// 80 adjectives × 90 nouns = ~7,190 unique combinations (all <= 22 chars)

const ADJECTIVES = [
  'Aquis', 'Flamme', 'Ekko', 'Lox',
  'Ruby', 'Emerald', 'Sapphire', 'Topaz',
  'Blue', 'Green', 'Red', 'Yellow', 'Dark', 'Light', 'White', 'Black',
  'Corrupted', 'Cleansed', 'Magic', 'Resonant', 'Vibrant', 'Spinning',
  'Looping', 'Pushable', 'Collidable', 'Falling', 'Fleeing', 'Walking',
  'Idle', 'Sleeping', 'Spawning', 'Fading', 'Pushing', 'Equipped',
  'Mined', 'Unmined', 'Active', 'Hidden', 'Missing', 'Zigzag',
  'Heavy', 'Bright', 'Clean', 'Global', 'Virtual',
  'Tiled', 'Offscreen', 'Random', 'Starter', 'Original', 'Young',
  'Open', 'Closed', 'Alpha', 'Debug', 'Valid', 'Bass',
  'Lava', 'Snow', 'Rain', 'Sand', 'Grass', 'Water',
  'Ice', 'Forest', 'Dungeon', 'Village', 'Island', 'Mountain',
  'Castle', 'Temple', 'Chasm', 'Overworld', 'Minimap', 'Cinematic',
  'Meditation', 'Upgrade', 'Treasure', 'Key',
] as const;

const NOUNS = [
  'Tashio', 'Ren', 'Minka', 'Rory', 'Vati', 'Manis',
  'Boar', 'Gecko', 'Bat', 'Mage', 'Villager', 'Spitter',
  'Lute', 'Fret', 'Note', 'Song', 'Track', 'String',
  'Tome', 'Idol', 'Gong', 'Orb', 'Sconce', 'Lantern',
  'Tunic', 'Potion', 'Berry', 'Coin', 'Chest', 'Crate',
  'Boulder', 'Mineral', 'Deposit', 'Furnace', 'Refinery', 'Signpost',
  'Resonance', 'Spellcast', 'Flame', 'Spitball', 'Projectile', 'Particle',
  'Chasm', 'Pit', 'Lava', 'WarpZone', 'Castle', 'Temple',
  'Dungeon', 'Forest', 'Village', 'Island', 'Mountain', 'Cabin',
  'Hut', 'Inn', 'Flower', 'Tree', 'Wall', 'Brick',
  'Collider', 'StateMachine', 'Animation', 'Sprite', 'Atlas', 'Grid',
  'Tile', 'Frame', 'Buffer', 'Timer', 'Cursor', 'Minimap',
  'Dialogue', 'Textbox', 'Vignette', 'Overlay', 'Scene', 'Table',
  'Entity', 'Object', 'Trigger', 'Switch', 'Button', 'Dpad',
  'Ring', 'Bag', 'Gear', 'Bed', 'Log', 'Cookie',
] as const;

export function generateTashioUsername(exclude?: string): string {
  for (let attempt = 0; attempt < 24; attempt++) {
    const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
    const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)];
    const adjLower = adj.toLowerCase();
    const nounLower = noun.toLowerCase();

    // Avoid redundant pairs like CastleCastle or CollidableCollider
    if (
      adjLower === nounLower ||
      adjLower.startsWith(nounLower.slice(0, 5)) ||
      nounLower.startsWith(adjLower.slice(0, 5))
    ) {
      continue;
    }

    const candidate = `${adj}${noun}`;
    if (candidate.length <= 24 && candidate !== exclude) {
      return candidate;
    }
  }
  return 'FlammeTashio';
}
