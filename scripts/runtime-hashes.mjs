import { currentRelease } from '../cli/build-info.mjs';
export { currentRelease };
import { buildInventory, saveInventory } from '../adapters/node-resource-inventory.ts';

export function computeResourceHashes(publicDir) {
  return buildInventory(publicDir, currentRelease).hashes;
}

export function writeResourceHashes(publicDir) {
  const inventory = buildInventory(publicDir, currentRelease);
  saveInventory(publicDir, inventory);
  return inventory.hashes;
}
