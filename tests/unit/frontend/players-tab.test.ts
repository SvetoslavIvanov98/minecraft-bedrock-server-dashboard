import { describe, it, expect } from 'vitest';
import {
  filterPlayersList,
  sortPlayersList,
  PlayerModalManager,
} from '../../../src/frontend/scripts/players-tab.js';

describe('Frontend Players Tab Logic', () => {
  const samplePlayers = [
    { name: 'Steve', xuid: '2535412345678901', ping: 35 },
    { name: 'Alex', xuid: '2535498765432109', ping: 12 },
    { name: 'ProGamer99', xuid: '2535400011122233', ping: 85 },
  ];

  it('filterPlayersList(): filters by case-insensitive name match', () => {
    const filtered = filterPlayersList(samplePlayers, 'prog');
    expect(filtered.length).toBe(1);
    expect(filtered[0].name).toBe('ProGamer99');
  });

  it('filterPlayersList(): filters by XUID substring match', () => {
    const filtered = filterPlayersList(samplePlayers, '987654');
    expect(filtered.length).toBe(1);
    expect(filtered[0].name).toBe('Alex');
  });

  it('filterPlayersList(): returns all players when search term is empty', () => {
    expect(filterPlayersList(samplePlayers, '').length).toBe(3);
    expect(filterPlayersList(samplePlayers, '   ').length).toBe(3);
  });

  it('sortPlayersList(): sorts by player name ascending/descending', () => {
    const asc = sortPlayersList(samplePlayers, 'name', true);
    expect(asc[0].name).toBe('Alex');
    expect(asc[2].name).toBe('Steve');

    const desc = sortPlayersList(samplePlayers, 'name', false);
    expect(desc[0].name).toBe('Steve');
    expect(desc[2].name).toBe('Alex');
  });

  it('sortPlayersList(): sorts by ping latency', () => {
    const asc = sortPlayersList(samplePlayers, 'ping', true);
    expect(asc[0].name).toBe('Alex'); // 12
    expect(asc[1].name).toBe('Steve'); // 35
    expect(asc[2].name).toBe('ProGamer99'); // 85
  });

  it('PlayerModalManager: manages Kick/Ban modal state transitions', () => {
    const modalMgr = new PlayerModalManager();
    expect(modalMgr.isOpen()).toBe(false);

    modalMgr.openKickModal('Steve');
    expect(modalMgr.isOpen()).toBe(true);
    expect(modalMgr.getTargetPlayer()).toBe('Steve');
    expect(modalMgr.getModalType()).toBe('kick');

    modalMgr.close();
    expect(modalMgr.isOpen()).toBe(false);
    expect(modalMgr.getTargetPlayer()).toBeNull();
  });
});
