import { CHARACTER_IDS, type CharacterId } from '@sma/shared';

/** Lobby lineup order with the highlighted character in the middle (shared by the 3D stage and the TV UI). */
export function lobbyOrder(sel: CharacterId): CharacterId[] {
  const others = CHARACTER_IDS.filter((c) => c !== sel);
  return [others[0]!, sel, others[1]!];
}
