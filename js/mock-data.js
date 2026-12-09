/* ============================================================
   BLACK MARKET GAME — Seed Data  (v2)
   Initial fictional data used when localStorage is empty.
   Includes questionCount, qualificationLimit, singleUse, usageHistory.
   ============================================================ */

const SEED_DATA = {
  teams: [
    { id: 't1', name: 'The Syndicate',    code: 'SYN', color: '#c9a84c', motto: 'Control the supply, control the game.',  members: 6 },
    { id: 't2', name: 'Shadow Pharma',    code: 'SHP', color: '#5b8a72', motto: 'Healing has a price.',                   members: 6 },
    { id: 't3', name: 'Crimson Cartel',   code: 'CRC', color: '#b53a4a', motto: 'Blood is thicker than water — and gold.',members: 5 },
    { id: 't4', name: 'Ghost Protocol',   code: 'GHP', color: '#7a8fb5', motto: 'You cannot fight what you cannot see.',  members: 6 },
    { id: 't5', name: 'The Prescribers',  code: 'PRX', color: '#a67bc5', motto: 'We write the rules.',                   members: 5 },
    { id: 't6', name: 'Venom Corp',       code: 'VNM', color: '#c97a4c', motto: 'One drop is all it takes.',              members: 6 },
    { id: 't7', name: 'Dark Matter',      code: 'DKM', color: '#4a90b5', motto: 'Invisible. Inevitable.',                members: 5 },
    { id: 't8', name: 'The Alchemists',   code: 'ALC', color: '#8bb54a', motto: 'We turn knowledge into gold.',           members: 6 },
  ],

  rounds: [
    { id: 'r1', name: 'Round 1 — The Opening Bid',    status: 'completed', maxScore: 100, type: 'Quiz',      questionCount: 20, qualificationLimit: 0 },
    { id: 'r2', name: 'Round 2 — Black Market Bazaar', status: 'completed', maxScore: 150, type: 'Clinical',  questionCount: 15, qualificationLimit: 0 },
    { id: 'r3', name: 'Round 3 — The Heist',           status: 'active',    maxScore: 200, type: 'Practical', questionCount: 10, qualificationLimit: 6 },
    { id: 'r4', name: 'Round 4 — The Grand Auction',   status: 'upcoming',  maxScore: 250, type: 'Auction',   questionCount: 0,  qualificationLimit: 4 },
  ],

  scores: [
    { teamId: 't1', roundId: 'r1', score: 85  }, { teamId: 't1', roundId: 'r2', score: 120 }, { teamId: 't1', roundId: 'r3', score: 160 },
    { teamId: 't2', roundId: 'r1', score: 72  }, { teamId: 't2', roundId: 'r2', score: 135 }, { teamId: 't2', roundId: 'r3', score: 145 },
    { teamId: 't3', roundId: 'r1', score: 90  }, { teamId: 't3', roundId: 'r2', score: 110 }, { teamId: 't3', roundId: 'r3', score: 170 },
    { teamId: 't4', roundId: 'r1', score: 65  }, { teamId: 't4', roundId: 'r2', score: 100 }, { teamId: 't4', roundId: 'r3', score: 130 },
    { teamId: 't5', roundId: 'r1', score: 78  }, { teamId: 't5', roundId: 'r2', score: 125 }, { teamId: 't5', roundId: 'r3', score: 155 },
    { teamId: 't6', roundId: 'r1', score: 82  }, { teamId: 't6', roundId: 'r2', score: 95  }, { teamId: 't6', roundId: 'r3', score: 140 },
    { teamId: 't7', roundId: 'r1', score: 70  }, { teamId: 't7', roundId: 'r2', score: 115 }, { teamId: 't7', roundId: 'r3', score: 165 },
    { teamId: 't8', roundId: 'r1', score: 88  }, { teamId: 't8', roundId: 'r2', score: 130 }, { teamId: 't8', roundId: 'r3', score: 150 },
  ],

  credits: [
    { teamId: 't1', balance: 4200 }, { teamId: 't2', balance: 3800 },
    { teamId: 't3', balance: 5100 }, { teamId: 't4', balance: 2900 },
    { teamId: 't5', balance: 3500 }, { teamId: 't6', balance: 3100 },
    { teamId: 't7', balance: 4600 }, { teamId: 't8', balance: 4000 },
  ],

  inventoryItems: [
    { id: 'i1',  name: 'Double Points Elixir', category: 'power-up', icon: '⚡', description: 'Doubles your score for one round.',           cost: 800,  rarity: 'rare',      singleUse: true },
    { id: 'i2',  name: 'Answer Shield',        category: 'power-up', icon: '🛡️', description: 'Blocks one wrong-answer penalty.',            cost: 400,  rarity: 'common',    singleUse: true },
    { id: 'i3',  name: 'Time Freeze',          category: 'power-up', icon: '⏳', description: 'Pauses the timer for 30 seconds.',            cost: 600,  rarity: 'uncommon',  singleUse: true },
    { id: 'i4',  name: 'Clue Fragment — Alpha',category: 'clue',     icon: '🔍', description: 'Partial clue for a bonus question.',          cost: 300,  rarity: 'common',    singleUse: false },
    { id: 'i5',  name: 'Clue Fragment — Omega',category: 'clue',     icon: '🔎', description: 'The other half of the bonus clue.',           cost: 300,  rarity: 'common',    singleUse: false },
    { id: 'i6',  name: 'Sabotage Vial',        category: 'power-up', icon: '☠️', description: 'Halves another team\'s score for one round.',  cost: 1200, rarity: 'legendary', singleUse: true },
    { id: 'i7',  name: 'Intel Dossier',        category: 'clue',     icon: '📂', description: 'Reveals the topic of the next round.',        cost: 500,  rarity: 'uncommon',  singleUse: false },
    { id: 'i8',  name: 'Immunity Token',       category: 'power-up', icon: '🔒', description: 'Protects against one sabotage.',              cost: 700,  rarity: 'rare',      singleUse: true },
    { id: 'i9',  name: 'Wildcard Entry',       category: 'power-up', icon: '🃏', description: 'Enter a bonus round for free.',               cost: 1000, rarity: 'rare',      singleUse: true },
    { id: 'i10', name: 'Black Market Ledger',  category: 'clue',     icon: '📒', description: 'Shows all teams\' credit balances.',          cost: 900,  rarity: 'rare',      singleUse: false },
  ],

  teamInventories: [
    { teamId: 't1', itemId: 'i1', qty: 1, acquiredVia: 'purchase' },
    { teamId: 't1', itemId: 'i4', qty: 1, acquiredVia: 'purchase' },
    { teamId: 't2', itemId: 'i2', qty: 2, acquiredVia: 'purchase' },
    { teamId: 't2', itemId: 'i7', qty: 1, acquiredVia: 'auction'  },
    { teamId: 't3', itemId: 'i6', qty: 1, acquiredVia: 'auction'  },
    { teamId: 't3', itemId: 'i3', qty: 1, acquiredVia: 'purchase' },
    { teamId: 't4', itemId: 'i2', qty: 1, acquiredVia: 'purchase' },
    { teamId: 't5', itemId: 'i8', qty: 1, acquiredVia: 'purchase' },
    { teamId: 't5', itemId: 'i5', qty: 1, acquiredVia: 'purchase' },
    { teamId: 't7', itemId: 'i9', qty: 1, acquiredVia: 'auction'  },
    { teamId: 't7', itemId: 'i3', qty: 1, acquiredVia: 'purchase' },
    { teamId: 't8', itemId: 'i10',qty: 1, acquiredVia: 'auction'  },
    { teamId: 't8', itemId: 'i4', qty: 1, acquiredVia: 'purchase' },
  ],

  auctions: [
    { id: 'a1', itemId: 'i6', status: 'completed', startingBid: 500, currentBid: 1200, winnerId: 't3', bids: [
        { teamId: 't1', amount: 500, time: '14:02' }, { teamId: 't3', amount: 700, time: '14:03' },
        { teamId: 't5', amount: 900, time: '14:05' }, { teamId: 't3', amount: 1200, time: '14:06' },
    ]},
    { id: 'a2', itemId: 'i9', status: 'completed', startingBid: 400, currentBid: 1000, winnerId: 't7', bids: [
        { teamId: 't7', amount: 400, time: '14:30' }, { teamId: 't2', amount: 600, time: '14:31' },
        { teamId: 't7', amount: 800, time: '14:33' }, { teamId: 't7', amount: 1000, time: '14:35' },
    ]},
    { id: 'a3', itemId: 'i10', status: 'completed', startingBid: 300, currentBid: 900, winnerId: 't8', bids: [
        { teamId: 't8', amount: 300, time: '15:00' }, { teamId: 't1', amount: 500, time: '15:02' },
        { teamId: 't8', amount: 900, time: '15:04' },
    ]},
    { id: 'a4', itemId: 'i1', status: 'active', startingBid: 400, currentBid: 650, winnerId: null, bids: [
        { teamId: 't4', amount: 400, time: '16:00' }, { teamId: 't6', amount: 550, time: '16:02' },
        { teamId: 't4', amount: 650, time: '16:04' },
    ]},
    { id: 'a5', itemId: 'i7', status: 'upcoming', startingBid: 300, currentBid: 300, winnerId: null, bids: [] },
  ],

  transactions: [
    { id: 'tx1',  teamId: 't1', type: 'purchase', description: 'Purchased Double Points Elixir',    amount: -800,  timestamp: '2026-11-24 10:15', roundId: null, auctionId: null, itemId: 'i1'  },
    { id: 'tx2',  teamId: 't1', type: 'purchase', description: 'Purchased Clue Fragment — Alpha',   amount: -300,  timestamp: '2026-11-24 10:22', roundId: null, auctionId: null, itemId: 'i4'  },
    { id: 'tx3',  teamId: 't2', type: 'purchase', description: 'Purchased Answer Shield ×2',        amount: -800,  timestamp: '2026-11-24 10:30', roundId: null, auctionId: null, itemId: 'i2'  },
    { id: 'tx4',  teamId: 't3', type: 'auction',  description: 'Won Sabotage Vial at auction',      amount: -1200, timestamp: '2026-11-24 14:06', roundId: null, auctionId: 'a1', itemId: 'i6'  },
    { id: 'tx5',  teamId: 't7', type: 'auction',  description: 'Won Wildcard Entry at auction',     amount: -1000, timestamp: '2026-11-24 14:35', roundId: null, auctionId: 'a2', itemId: 'i9'  },
    { id: 'tx6',  teamId: 't8', type: 'auction',  description: 'Won Black Market Ledger at auction',amount: -900,  timestamp: '2026-11-24 15:04', roundId: null, auctionId: 'a3', itemId: 'i10' },
    { id: 'tx7',  teamId: 't1', type: 'reward',   description: 'Round 1 — Completion bonus',        amount: 500,   timestamp: '2026-11-24 09:00', roundId: 'r1', auctionId: null, itemId: null  },
    { id: 'tx8',  teamId: 't3', type: 'reward',   description: 'Round 1 — Top scorer bonus',        amount: 800,   timestamp: '2026-11-24 09:00', roundId: 'r1', auctionId: null, itemId: null  },
    { id: 'tx9',  teamId: 't5', type: 'purchase', description: 'Purchased Immunity Token',          amount: -700,  timestamp: '2026-11-24 11:00', roundId: null, auctionId: null, itemId: 'i8'  },
    { id: 'tx10', teamId: 't5', type: 'purchase', description: 'Purchased Clue Fragment — Omega',   amount: -300,  timestamp: '2026-11-24 11:05', roundId: null, auctionId: null, itemId: 'i5'  },
    { id: 'tx11', teamId: 't2', type: 'auction',  description: 'Won Intel Dossier at auction',      amount: -500,  timestamp: '2026-11-24 13:00', roundId: null, auctionId: null, itemId: 'i7'  },
    { id: 'tx12', teamId: 't6', type: 'reward',   description: 'Round 2 — Participation bonus',     amount: 300,   timestamp: '2026-11-24 12:00', roundId: 'r2', auctionId: null, itemId: null  },
    { id: 'tx13', teamId: 't4', type: 'purchase', description: 'Purchased Answer Shield',           amount: -400,  timestamp: '2026-11-24 10:45', roundId: null, auctionId: null, itemId: 'i2'  },
    { id: 'tx14', teamId: 't7', type: 'purchase', description: 'Purchased Time Freeze',             amount: -600,  timestamp: '2026-11-24 11:20', roundId: null, auctionId: null, itemId: 'i3'  },
    { id: 'tx15', teamId: 't8', type: 'purchase', description: 'Purchased Clue Fragment — Alpha',   amount: -300,  timestamp: '2026-11-24 11:30', roundId: null, auctionId: null, itemId: 'i4'  },
    { id: 'tx16', teamId: 't3', type: 'purchase', description: 'Purchased Time Freeze',             amount: -600,  timestamp: '2026-11-24 12:30', roundId: null, auctionId: null, itemId: 'i3'  },
  ],

  usageHistory: [],
};
