import { describe, expect, it } from 'vitest';
import { ALL_CARDS, CARDS_BY_ID, CUSTOM_CARDS, OTHER_YEAR_CARDS, TEAMS, YEARS } from '../data/catalog';
import { applyAction, cardFieldingAt, chartRanges, createGame, fieldingAt, getPrompt, runs, speedLabel } from '../engine';
import type { GameState, HitterCard } from '../engine';
import { applyPlatoons, autoFill, draftCardIds, draftCost, draftFromPreset, draftIssues, emptyDraft, platoonText, POINT_CAP, realTeamDraft, toTeamSetup } from './roster';
import { restoreDraft, SAVED_TEAMS, SAVED_TEAMS_BY_ID, savedTeamDraft } from './savedTeams';

function seededRandom(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('the card list', () => {
  it('has the 1,249 regular cards from 2000 and 2001', () => {
    expect(ALL_CARDS).toHaveLength(1249);
    expect(new Set(ALL_CARDS.map((c) => c.id)).size).toBe(1249);
  });

  it('has a chart covering exactly 1 to 20 on every card', () => {
    for (const card of ALL_CARDS) {
      const ranges = chartRanges(card);
      expect(ranges[0].from, card.id).toBe(1);
      expect(ranges.at(-1)?.to, card.id).toBe(20);
    }
  });

  it('caps On-Base at 10 on every card, including the few printed higher', () => {
    const hitters = [...ALL_CARDS, ...OTHER_YEAR_CARDS].filter((c): c is HitterCard => c.kind === 'hitter');
    expect(Math.max(...hitters.map((c) => c.onBase))).toBe(10);
    // Printed 11, 11 and 12.
    for (const id of ['2001-BS-310', '2001-BS-450', '2002-BS-173']) expect((CARDS_BY_ID[id] as HitterCard).onBase, id).toBe(10);
  });

  it('caps Speed at 20 on every card', () => {
    const hitters = [...ALL_CARDS, ...OTHER_YEAR_CARDS].filter((c): c is HitterCard => c.kind === 'hitter');
    expect(Math.max(...hitters.map((c) => c.speed))).toBe(20);
    // Scott Podsednik 2005 prints 24.
    expect((CARDS_BY_ID['2005-BS-184'] as HitterCard).speed).toBe(20);
  });

  it('has Matt Walbeck at C+7', () => {
    const card = CARDS_BY_ID['2000-BS-15'] as HitterCard;
    expect(card.name).toBe('Matt Walbeck');
    expect(card.positions[0]).toEqual({ pos: 'C', fielding: 7 });
  });
});

describe('charts read from real card scans', () => {
  const printed = (id: string) => chartRanges(CARDS_BY_ID[id]).map((r) => `${r.from}-${r.to} ${r.result}`);

  it('matches Mike Timlin, 2000 base 63', () => {
    expect(CARDS_BY_ID['2000-BS-63'].name).toBe('Mike Timlin');
    expect(printed('2000-BS-63')).toEqual(['1-4 SO', '5-6 PU', '7-12 GB', '13-15 FB', '16-17 BB', '18-19 1B', '20-20 2B']);
  });

  it('matches Derek Jeter, 2000 base 301', () => {
    expect(CARDS_BY_ID['2000-BS-301'].name).toBe('Derek Jeter');
    expect(printed('2000-BS-301')).toEqual(['1-1 SO', '2-3 GB', '4-8 BB', '9-15 1B', '16-16 1B+', '17-17 2B', '18-18 3B', '19-20 HR']);
  });

  it('matches Kenny Rogers, 2001 base 445', () => {
    expect(CARDS_BY_ID['2001-BS-445'].name).toBe('Kenny Rogers');
    expect(printed('2001-BS-445')).toEqual(['1-2 PU', '3-5 SO', '6-12 GB', '13-15 FB', '16-16 BB', '17-19 1B', '20-20 2B']);
  });
});

describe('real teams', () => {
  const keys = YEARS.flatMap((year) => TEAMS.map((team) => ({ year, code: team.code })));

  it('can field every team, or tells us which it cannot', () => {
    const cannot = keys.filter((key) => realTeamDraft(key) === null);
    expect(cannot).toEqual([]);
  });

  it('builds a legal team for every franchise and year', () => {
    for (const key of keys) {
      const draft = realTeamDraft(key);
      if (!draft) continue;
      expect(draftIssues(draft), `${key.year} ${key.code}`).toEqual([]);
    }
  });
});

describe('random drafts', () => {
  it('always fits the cap and is ready to play', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const draft = autoFill(emptyDraft('Test'), seededRandom(seed));
      expect(draftIssues(draft), `seed ${seed}`).toEqual([]);
      expect(draftCost(draft)).toBeLessThanOrEqual(POINT_CAP);
    }
  });

  it('keeps cards already chosen', () => {
    const start = emptyDraft('Test');
    start.lineup[0].cardId = '2000-BS-15';
    const draft = autoFill(start, seededRandom(7));
    expect(draft.lineup.some((entry) => entry.cardId === '2000-BS-15')).toBe(true);
  });
});

/** Plays a whole game making random legal choices. */
function playGame(away: ReturnType<typeof toTeamSetup>, home: ReturnType<typeof toTeamSetup>, seed: number) {
  const random = seededRandom(seed);
  const cards = Object.fromEntries(
    [away, home].flatMap((team) =>
      [...team.lineup.map((e) => e.cardId), ...team.rotation, ...team.bullpen, ...team.bench].map((id) => [id, CARDS_BY_ID[id]]),
    ),
  );
  let s: GameState = createGame({ away, home, cards, seed });
  let steps = 0;
  for (let prompt = getPrompt(s); prompt; prompt = getPrompt(s)) {
    const action = prompt.actions[Math.floor(random() * prompt.actions.length)];
    s = applyAction(s, prompt.actor, action).state;
    // The rules that must hold after every single move.
    const onBase = s.bases.filter(Boolean);
    expect(new Set(onBase).size).toBe(onBase.length);
    expect(s.outs).toBeLessThan(3);
    for (const side of ['away', 'home'] as const) {
      const team = s.teams[side];
      expect(new Set(team.lineup.map((e) => e.cardId)).size).toBe(9);
      expect(new Set(team.lineup.map((e) => e.slot)).size).toBe(9);
      for (const entry of team.lineup) {
        if (entry.slot === 'DH') continue;
        const card = s.cards[entry.cardId] as HitterCard;
        expect(card.positions.length).toBeGreaterThan(0);
      }
    }
    if (++steps > 20000) throw new Error('Game never ended');
  }
  return s;
}

describe('whole games', () => {
  it('always finish with a winner and consistent stats', () => {
    let games = 0;
    let totalRuns = 0;
    let plateAppearances = 0;
    let timesOnBase = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const random = seededRandom(seed * 31);
      const away = toTeamSetup(autoFill(emptyDraft('A'), random));
      const home = toTeamSetup(autoFill(emptyDraft('H'), random));
      const s = playGame(away, home, seed);
      expect(s.winner).not.toBeNull();
      const a = runs(s, 'away');
      const h = runs(s, 'home');
      expect(a).not.toBe(h);
      expect(s.winner).toBe(h > a ? 'home' : 'away');

      for (const side of ['away', 'home'] as const) {
        const lines = Object.values(s.teams[side].batting);
        expect(lines.reduce((sum, l) => sum + l.r, 0)).toBe(runs(s, side));
        expect(lines.reduce((sum, l) => sum + l.h, 0)).toBe(s.teams[side].hits);
        plateAppearances += lines.reduce((sum, l) => sum + l.ab + l.bb, 0);
        timesOnBase += lines.reduce((sum, l) => sum + l.h + l.bb, 0);
      }
      games += 1;
      totalRuns += a + h;
    }
    const perTeam = totalRuns / games / 2;
    const onBasePct = timesOnBase / plateAppearances;
    // Random managing isn't good managing, but the game should still look like baseball.
    expect(perTeam).toBeGreaterThan(2);
    expect(perTeam).toBeLessThan(9);
    expect(onBasePct).toBeGreaterThan(0.28);
    expect(onBasePct).toBeLessThan(0.42);
  }, 120000);

  it('is repeatable from the same seed and choices', () => {
    const away = toTeamSetup(draftFromPreset({ year: 2001, code: 'NYY' }));
    const home = toTeamSetup(draftFromPreset({ year: 2001, code: 'SEA' }));
    expect(playGame(away, home, 42)).toEqual(playGame(away, home, 42));
  });
});

describe('saved teams', () => {
  it('are playable as-is, over the cap', () => {
    for (const team of SAVED_TEAMS) {
      const draft = savedTeamDraft(team);
      expect(draftIssues(draft), team.name).toEqual([]);
      for (const id of draftCardIds(draft)) expect(CARDS_BY_ID[id], `${team.name}: ${id}`).toBeDefined();
    }
    const mariners = savedTeamDraft(SAVED_TEAMS_BY_ID['kraigs-mariners']);
    expect(draftCost(mariners)).toBeGreaterThan(POINT_CAP);
  });

  it("has Kraig's Mariners with the cards as listed", () => {
    const draft = savedTeamDraft(SAVED_TEAMS_BY_ID['kraigs-mariners']);
    const label = (id: string) => `${CARDS_BY_ID[id].year} ${CARDS_BY_ID[id].name}`;
    expect(Object.fromEntries(draft.lineup.map((e) => [e.slot, label(e.cardId as string)]))).toEqual({
      C: '2000 Tom Lampkin',
      '1B': '2002 Richie Sexson',
      '2B': '2001 Roberto Alomar',
      SS: '2001 Alex Rodriguez',
      '3B': '2000 Jeff Cirillo',
      LF: '2000 Larry Walker',
      CF: '2000 Ken Griffey Jr.',
      RF: '2001 Ichiro Suzuki',
      DH: '2000 Edgar Martinez',
    });
    expect(draft.lineup.map((e) => CARDS_BY_ID[e.cardId as string].name)).toEqual([
      'Ichiro Suzuki',
      'Edgar Martinez',
      'Ken Griffey Jr.',
      'Larry Walker',
      'Alex Rodriguez',
      'Richie Sexson',
      'Roberto Alomar',
      'Tom Lampkin',
      'Jeff Cirillo',
    ]);
    expect(draft.rotation.map((id) => label(id as string))).toEqual([
      '2000 Randy Johnson',
      '2000 Curt Schilling',
      '2003 Jamie Moyer',
      '2000 Ramon Martinez',
      '2003 Joel Pineiro',
    ]);
    expect(draft.bullpen.map(label)).toEqual([
      '2001 Kazuhiro Sasaki',
      '2004 Rafael Soriano',
      '2000 Billy Wagner',
      '2002 Jeff Nelson',
      '2000 Mike Venafro',
      '2001 Dave Weathers',
    ]);
  });

  it('has the Timberjacks with the cards as listed, Thomas at 1B and Nomar at 3B', () => {
    const draft = savedTeamDraft(SAVED_TEAMS_BY_ID.timberjacks);
    const label = (id: string) => `${CARDS_BY_ID[id].year} ${CARDS_BY_ID[id].name}`;
    expect(Object.fromEntries(draft.lineup.map((e) => [e.slot, label(e.cardId as string)]))).toEqual({
      C: '2000 Ivan Rodriguez',
      '1B': '2001 Frank Thomas',
      '2B': '2001 Jeff Frye',
      SS: '2002 David Eckstein',
      '3B': '2001 Nomar Garciaparra',
      LF: '2000 Rickey Henderson',
      CF: '2001 Juan Pierre',
      RF: '2001 Darin Erstad',
      DH: '2000 Marquis Grissom',
    });
    expect(draft.rotation.map((id) => label(id as string))).toEqual([
      '2004 Mark Mulder',
      '2003 Barry Zito',
      '2004 Tim Hudson',
      '2000 Mike Hampton',
      '2000 Terry Mulholland',
    ]);
    // Mulder is his 2004 Pennant Run card, Control 5, not the base-set Control 4.
    expect(draft.rotation[0]).toBe('2004-PR-31');
    expect((CARDS_BY_ID['2004-PR-31'] as { control: number }).control).toBe(5);
    expect(draft.bullpen.map(label)).toEqual([
      '2000 Keith Foulke',
      '2002 Jason Isringhausen',
      '2000 Jeff Zimmerman',
      '2002 Josias Manzanillo',
      '2000 Jason Christiansen',
      '2000 Pedro Borbon',
    ]);
    const thomas = CARDS_BY_ID['2001-BS-107'] as HitterCard;
    const nomar = CARDS_BY_ID['2001-BS-68'] as HitterCard;
    // A DH plays first and an infielder plays anywhere in the infield, at +0 off their cards.
    expect(fieldingAt(thomas, '1B')).toBe(0);
    expect(fieldingAt(nomar, '3B')).toBe(0);
    // That holds for every team, so the lineup stays legal after an edit too.
    expect(draftIssues({ ...draft, capExempt: false, savedTeam: undefined })).toEqual([]);
  });

  it('has the Hanging Chads in the batting order as given', () => {
    const draft = savedTeamDraft(SAVED_TEAMS_BY_ID['hanging-chads']);
    const label = (id: string) => `${CARDS_BY_ID[id].year} ${CARDS_BY_ID[id].name}`;
    expect(draft.lineup.map((e) => `${e.slot} ${label(e.cardId as string)}`)).toEqual([
      '2B 2000 Randy Velarde',
      'SS 2000 Derek Jeter',
      'RF 2000 Shawn Green',
      'DH 2000 Brian Giles',
      '1B 2001 Todd Helton',
      '3B 2002 Tino Martinez',
      'CF 2001 Bernie Williams',
      'C 2001 Jorge Posada',
      "LF 2000 Paul O'Neill",
    ]);
    expect(draft.rotation.map((id) => label(id as string))).toEqual([
      '2000 Kevin Brown',
      '2002 Andy Pettitte',
      '2001 Mike Mussina',
      '2002 Kazuhisa Ishii',
      '2000 Chuck Finley',
    ]);
    expect(draft.bullpen.map(label)).toEqual([
      '2000 Alan Embree',
      '2002 Jeff Fassero',
      '2002 Chad Fox',
      '2002 Mariano Rivera',
      '2001 Dan Miceli',
      '2001 Lance Painter',
    ]);
    expect(draft.bench.map(label)).toEqual(['2000 Chad Curtis']);
  });

  it("platoons O'Neill against right-handers and Curtis against lefties", () => {
    const draft = savedTeamDraft(SAVED_TEAMS_BY_ID['hanging-chads']);
    const leftField = (d: typeof draft) => CARDS_BY_ID[d.lineup.find((e) => e.slot === 'LF')?.cardId as string].name;
    const benchNames = (d: typeof draft) => d.bench.map((id) => CARDS_BY_ID[id].name);
    const vsRighty = applyPlatoons(draft, 'R');
    const vsLefty = applyPlatoons(draft, 'L');
    expect([leftField(vsRighty), benchNames(vsRighty)]).toEqual(["Paul O'Neill", ['Chad Curtis']]);
    expect([leftField(vsLefty), benchNames(vsLefty)]).toEqual(['Chad Curtis', ["Paul O'Neill"]]);
    expect(leftField(applyPlatoons(vsLefty, 'R'))).toBe("Paul O'Neill");
    expect(draftIssues(vsRighty)).toEqual([]);
    expect(draftIssues(vsLefty)).toEqual([]);
    expect(platoonText(draft)).toEqual(["Paul O'Neill vs righties, Chad Curtis vs lefties"]);
    // Teams without a platoon are left alone.
    const mariners = savedTeamDraft(SAVED_TEAMS_BY_ID['kraigs-mariners']);
    expect(applyPlatoons(mariners, 'L')).toBe(mariners);
  });

  it('has the Wiffleballers in the batting order as given', () => {
    const draft = savedTeamDraft(SAVED_TEAMS_BY_ID.wiffleballers);
    const label = (id: string) => `${CARDS_BY_ID[id].year} ${CARDS_BY_ID[id].name}`;
    expect(draft.lineup.map((e) => `${e.slot} ${label(e.cardId as string)}`)).toEqual([
      'LF 2005 Scott Podsednik',
      'RF 2000 Bobby Abreu',
      '3B 2000 Chipper Jones',
      '1B 2000 Andres Galarraga',
      'CF 2001 Andruw Jones',
      'DH 2002 Adam Dunn',
      'C 2002 Paul Lo Duca',
      '2B 2002 Marcus Giles',
      'SS 2004 Rafael Furcal',
    ]);
    expect(draft.rotation.map((id) => label(id as string))).toEqual([
      '2000 Pedro Martinez',
      '2003 Jarrod Washburn',
      '2001 Greg Maddux',
      '2000 Kerry Wood',
      '2000 Brad Radke',
    ]);
    expect(draft.bullpen.map(label)).toEqual([
      '2005 Tim Spooneybarger',
      '2000 Ugueth Urbina',
      '2002 John Smoltz',
      '2004 Tom Gordon',
      '2000 Billy Koch',
      '2002 Jorge Julio',
    ]);
    // Smoltz comes out of the bullpen, so it's his reliever card.
    expect((CARDS_BY_ID['2002-TD-150'] as { role: string }).role).toBe('Reliever');
  });

  it('has the Peacemakers, Front Street Bombers and Homestead Grays as given', () => {
    const order = (id: string) => savedTeamDraft(SAVED_TEAMS_BY_ID[id]).lineup.map((e) => `${e.slot} ${CARDS_BY_ID[e.cardId as string].name}`);
    const staff = (id: string) => {
      const draft = savedTeamDraft(SAVED_TEAMS_BY_ID[id]);
      return [...draft.rotation, ...draft.bullpen, ...draft.bench].map((cardId) => `${CARDS_BY_ID[cardId as string].year} ${CARDS_BY_ID[cardId as string].name}`);
    };
    expect(order('peacemakers')).toEqual([
      'LF Coco Crisp', 'RF Ray Lankford', 'DH Gary Sheffield', 'C Mike Piazza', 'SS Miguel Tejada',
      '3B Eric Chavez', '1B Jeff Conine', 'CF Vernon Wells', '2B Mark Grudzielanek',
    ]);
    expect(staff('peacemakers')).toEqual([
      '2002 Vicente Padilla', '2000 Bret Saberhagen', '2005 Rich Harden', '2000 Eric Milton', '2002 Roy Oswalt',
      '2004 Paul Quantrill', '2000 Mike Remlinger', '2000 Jeff Shaw', '2002 Trevor Hoffman', '2000 Mike Jackson', '2004 LaTroy Hawkins',
      '2000 Todd Zeile',
    ]);
    expect(order('front-street-bombers')).toEqual([
      '2B Quilvio Veras', 'SS Jeff Kent', 'LF Barry Bonds', '1B Mark McGwire', 'RF David Justice',
      '3B Jay Bell', 'DH Jeromy Burnitz', 'C Javy Lopez', 'CF Timoniel Perez',
    ]);
    expect(staff('front-street-bombers')).toEqual([
      '2000 Shane Reynolds', '2000 David Wells', '2003 Kevin Millwood', '2002 Wade Miller', '2000 John Halama',
      '2000 Troy Percival', '2001 Mike Fetters', '2000 Jason Grimsley', '2000 Doug Jones', '2001 Jim Mecir', '2004 Danys Baez',
    ]);
    expect(order('homestead-grays')).toEqual([
      'SS Omar Vizquel', 'RF Steve Finley', 'LF Tony Gwynn', '1B Jason Giambi', '2B Edgardo Alfonzo',
      '3B Jose Vidro', 'C Jason LaRue', 'DH Will Clark', 'CF Terrence Long',
    ]);
    expect(staff('homestead-grays')).toEqual([
      '2004 Roger Clemens', '2004 Mark Prior', '2004 Josh Beckett', '2004 Tom Glavine', "2001 Jeff D'Amico",
      '2000 Scott Williamson', '2001 Robb Nen', '2001 Gabe White', '2001 Rich Garces', '2000 Mike Timlin', '2000 Pat Rapp',
    ]);
    // The named sets: Harden's Trading Deadline, Hoffman's and Glavine's Super Season cards.
    expect(['2005-TD-30', '2002-PR-121', '2004-TD-110'].every((id) => id in CARDS_BY_ID)).toBe(true);
  });

  it('has the Aviators through the Smoke Jumpers as given', () => {
    // Each lineup in batting order as slot, year and name; then rotation, bullpen and bench.
    const given: Record<string, [string[], string[]]> = {
      aviators: [
        [
          'SS 2001 Mike Bordick', 'LF 2000 Dante Bichette', '1B 2000 Rafael Palmeiro', 'DH 2000 Albert Belle',
          '3B 2000 Ryan Klesko', 'RF 2000 Ben Grieve', 'CF 2000 Geoff Jenkins', 'C 2000 Brent Mayne', '2B 2001 Todd Walker',
        ],
        [
          '2000 Denny Neagle', '2005 Odalis Perez', '2001 Chan Ho Park', '2000 Alex Fernandez', '2000 Kirk Rueter',
          '2001 Aaron Fultz', '2000 Turk Wendell', '2004 Mike Stanton', '2001 Matt Mantei', '2001 Rick Aguilera',
          '2000 Kevin McGlinchy',
        ],
      ],
      railroaders: [
        [
          '2B 2000 Ron Belliard', 'LF 2000 Alex Ochoa', 'RF 2001 Richard Hidalgo', 'DH 2001 Manny Ramirez', '3B 2000 Mo Vaughn',
          '1B 2000 John Olerud', 'C 2001 Ramon Hernandez', 'SS 2000 Kevin Stocker', 'CF 2000 Darren Lewis',
        ],
        [
          '2001 Jon Lieber', '2003 Livan Hernandez', '2000 Pete Harnisch', '2000 Jason Schmidt', '2000 Orel Hershiser',
          '2000 John Wetteland', '2000 Bob Wickman', '2000 Brad Clontz', '2001 Mark Guthrie', '2001 Kevin Walker',
          '2004 Rheal Cormier', '2001 Greg Colbrunn', '2002 Rey Ordonez',
        ],
      ],
      'big-ws': [
        [
          'CF 2000 Doug Glanville', 'DH 2000 Kevin Young', 'RF 2000 Ellis Burks', 'LF 2001 Moises Alou', '3B 2001 Ken Caminiti',
          'C 2000 Mike Lieberthal', 'SS 2001 Travis Fryman', '1B 2000 Rico Brogna', '2B 2000 Eric Young',
        ],
        [
          '2004 Bartolo Colon', '2000 Sterling Hitchcock', '2002 Javier Vazquez', '2005 Wilson Alvarez', '2004 Shawn Chacon',
          '2002 Paul Shuey', '2000 Armando Benitez', '2000 Bob Howry', '2000 Brian Moehler', '2000 Mike Trombley',
          '2000 C.J. Nitkowski', '2000 Alex Gonzalez',
        ],
      ],
      'ninja-turtles': [
        [
          'CF 2002 Carlos Beltran', 'RF 2000 Al Martin', 'LF 2000 Henry Rodriguez', '1B 2000 John Jaha', '3B 2000 Robin Ventura',
          'C 2000 Eddie Taubensee', 'SS 2000 Jeff Blauser', '2B 2001 Damion Easley', 'DH 2000 Luis Polonia',
        ],
        [
          '2000 Jose Lima', '2003 Pat Hentgen', '2004 Steve Trachsel', '2001 Kevin Tapani', '2000 Todd Stottlemyre',
          '2000 Steve Reed', '2000 Mike Magnante', '2000 Dan Plesac', '2000 Scott Erickson', '2002 Steve Karsay',
          '2000 Jesse Orosco', '2000 Wally Joyner',
        ],
      ],
      'hot-gloves': [
        [
          '2B 2002 Jimmy Rollins', 'CF 2002 Mark Kotsay', '1B 2002 Jose Hernandez', 'RF 2000 Reggie Sanders',
          'DH 2000 Harold Baines', '3B 2001 Rich Aurilia', 'C 2004 Mike Matheny', 'LF 2000 Bubba Trammell',
          'SS 2002 Royce Clayton',
        ],
        [
          '2002 J.C. Romero', '2002 Steve Sparks', '2003 Mark Buehrle', '2005 Chris Carpenter', '2000 Armando Reynoso',
          '2001 Todd Jones', '2004 Francisco Rodriguez', '2002 Kyle Farnsworth', '2002 Sean Lowe', '2000 Ron Villone',
          '2000 Paul Byrd', '2002 Tony Womack', '2002 Rey Sanchez',
        ],
      ],
      swashbucklers: [
        [
          'SS 2000 Barry Larkin', 'DH 2001 Magglio Ordonez', 'LF 2001 Vladimir Guerrero', '1B 2000 Carlos Delgado',
          'C 2001 Charles Johnson', 'CF 2000 Rondell White', 'RF 2000 Raul Mondesi', '3B 2000 Dean Palmer',
          '2B 2000 Fernando Vina',
        ],
        [
          '2003 Esteban Loaiza', '2003 Tim Wakefield', '2003 Kyle Lohse', '2001 Al Leiter', '2004 Mark Redman',
          '2001 Jose Jimenez', '2002 Steve Kline', '2004 Chad Cordero', '2000 Mark Petkovsek', '2001 Felix Rodriguez',
          '2000 Graeme Lloyd', '2000 Warren Morris',
        ],
      ],
      'los-gatos': [
        [
          '2B 2000 Luis Castillo', '1B 2000 Jeff Bagwell', 'CF 2001 Jim Edmonds', 'LF 2000 Juan Gonzalez',
          '3B 2001 Fernando Tatis', 'DH 2000 Jim Thome', 'RF 2001 Rusty Greer', 'C 2001 Henry Blanco', 'SS 2000 Craig Biggio',
        ],
        [
          '2005 Ben Sheets', '2002 Jose Rijo', '2003 Zach Day', '2003 Matt Morris', '2000 David Cone', '2001 Ramiro Mendoza',
          '2001 Rick White', '2000 Terry Adams', '2001 Scott Strickland', '2001 Rod Beck', '2004 Curtis Leskanic',
        ],
      ],
      pachyderms: [
        [
          'CF 2000 Kenny Lofton', 'C 2000 Jason Kendall', 'LF 2001 Johnny Damon', '1B 2001 Troy Glaus', 'RF 2001 Bobby Higginson',
          '3B 2001 Scott Rolen', 'DH 2001 Tim Salmon', '2B 2000 Jose Offerman', 'SS 2001 Mark McLemore',
        ],
        [
          '2002 Roy Halladay', '2004 Kenny Rogers', '2002 Bud Smith', '2003 Gil Meche', '2002 Shawn Estes', '2000 Bob Wells',
          '2001 Felix Heredia', '2001 Kelly Wunsch', '2002 Danny Graves', '2002 Ricardo Rincon', '2002 John Franco',
        ],
      ],
      'upper-deckers': [
        [
          'DH 2001 Matt Lawton', '2B 2001 Denny Hocking', 'LF 2001 John Vander Wal', 'RF 2001 Jose Guillen',
          '1B 2000 Erubiel Durazo', '3B 2001 Mike Sweeney', 'CF 2001 Jay Payton', 'C 2001 Todd Pratt', 'SS 2001 Damian Jackson',
        ],
        [
          '2001 Tony Armas Jr.', '2001 Rick Helling', '2001 Albie Lopez', '2000 Omar Daal', '2001 Kelvim Escobar',
          '2004 Brad Lidge', '2002 Matt Anderson', '2001 Onan Masaoka', '2000 Hector Carrasco', '2001 Justin Speier',
          '2002 Satoru Komiyama', '2001 Desi Relaford',
        ],
      ],
      'cracker-jax': [
        [
          'LF 2001 J.D. Drew', 'CF 2001 Carl Everett', 'DH 2000 Mark Quinn', '1B 2000 Fred Mcgriff', 'RF 2001 Luis Gonzalez',
          '3B 2000 Matt Williams', '2B 2000 Vinny Castilla', 'C 2001 Brad Ausmus', 'SS 2000 Tony Batista',
        ],
        [
          '2000 Andy Ashby', '2003 Orlando Hernandez', '2005 Woody Williams', '2000 Jeff Suppan', '2003 Ted Lilly',
          '2001 Todd Van Poppel', '2000 Tim Crabtree', '2002 Mike DeJean', '2001 Arthur Rhodes', '2000 Todd Ritchie',
          '2001 Eddie Guardado',
        ],
      ],
      interstellars: [
        [
          'SS 2000 Chuck Knoblauch', '2B 2000 Ray Durham', 'DH 2001 Sammy Sosa', '3B 2001 Phil Nevin', 'RF 2000 Greg Vaughn',
          'CF 2000 Marvin Benard', 'C 2001 Todd Hundley', '1B 2001 J.T. Snow', 'LF 2001 Brady Anderson',
        ],
        [
          '2000 Gil Heredia', '2005 Jake Peavy', '2000 Mike Sirotka', '2000 Jose Rosado', '2000 Dave Burba', '2000 John Rocker',
          '2004 Damaso Marte', '2000 Scott Sauerbeck', '2001 Mark Wohlers', '2000 Greg Swindell', '2000 Steve Montgomery',
          '2001 Pokey Reese',
        ],
      ],
      dinos: [
        [
          'CF 2000 F.P. Santangelo', '1B 2000 Mark Grace', '3B 2001 Adrian Beltre', 'RF 2000 Matt Stairs',
          'DH 2001 Trenidad Hubbard', '2B 2001 Derrek Lee', 'LF 2000 Troy OLeary', 'C 2001 Darrin Fletcher', 'SS 2000 Ed Sprague',
        ],
        [
          '2002 Josh Towers', '2005 Matt Clement', '2000 Andy Benes', '2001 Ryan Dempster', '2000 Dave Mlicki',
          '2003 Johan Santana', '2002 Victor Zambrano', '2002 Shigetoshi Hasegawa', '2000 Scott Sullivan', '2002 Ryan Drese',
          '2002 Nelson Figueroa', '2000 Shannon Stewart', '2000 Scott Brosius', '2000 Mark Loretta', '2000 Carlos Lee',
          '2000 Bernard Gilkey',
        ],
      ],
      'smoke-jumpers': [
        [
          'DH 2001 Roger Cedeno', 'CF 2001 Mike Cameron', 'RF 2002 Garret Anderson', '1B 2001 Pat Burrell', '3B 2001 Paul Konerko',
          'SS 2001 Joe Randa', 'C 2001 Chad Kreuter', '2B 2001 Julio Lugo', 'LF 2001 Rich Becker',
        ],
        [
          '2001 Frank Castillo', '2001 Jesus Sanchez', '2002 Scott Schoeneweis', '2001 Rick Ankiel', '2001 Kris Benson',
          '2002 Jose Mesa', '2003 D.J. Carrasco', '2003 Chris Hammond', '2003 Francisco Cordero', '2003 Joe Beimel',
          '2002 Esteban Yan', '2001 Frank Catalanotto',
        ],
      ],
    };
    const label = (cardId: string | null) => `${CARDS_BY_ID[cardId as string].year} ${CARDS_BY_ID[cardId as string].name}`;
    for (const [id, [lineup, staff]] of Object.entries(given)) {
      const draft = savedTeamDraft(SAVED_TEAMS_BY_ID[id]);
      expect(draft.lineup.map((e) => `${e.slot} ${label(e.cardId)}`), id).toEqual(lineup);
      expect([...draft.rotation, ...draft.bullpen, ...draft.bench].map(label), id).toEqual(staff);
    }
    // Two lineups as sent put a hitter where his card can't play: Kevin Young, a 1B card, in right
    // for the Big W's, and 2002 Tony Womack, a SS card, in left for the Hot Gloves.
    expect(fieldingAt(CARDS_BY_ID['2000-BS-356'] as HitterCard, 'RF')).toBeNull();
    expect(fieldingAt(CARDS_BY_ID['2002-BS-26'] as HitterCard, 'LF')).toBeNull();
    // The named sets: Hentgen's Pennant Run Super Season, Franco's Super Season and Anderson's All-Star Game cards.
    expect(['2003-PR-107', '2002-PR-92', '2002-ASG-1'].every((id) => id in CARDS_BY_ID)).toBe(true);
  });

  it('has the Paratroopers, Trout Bums and Fireworks as given', () => {
    // Each lineup in batting order as slot, year and name; then rotation, bullpen and bench.
    const given: Record<string, [string[], string[]]> = {
      paratroopers: [
        [
          'CF 2000 Peter Bergeron', 'SS 2001 Ricky Gutierrez', 'DH 2000 Cliff Floyd', '1B 2000 Eric Karros', 'RF 2001 Jay Buhner',
          '3B 2001 Mike Lowell', 'LF 2001 Michael Tucker', 'C 2001 Joe Girardi', '2B 1995 Mickey Morandini',
        ],
        [
          '2001 Darryl Kile', '2001 Paul Abbott', '2002 Randy Wolf', '2001 James Baldwin', '2001 Robert Person', '2001 Lou Pote',
          '2001 Jay Powell', '2001 Al Levine', '2001 Jeff Brantley', '2003 Lance Carter', '2001 Ray King',
        ],
      ],
      'trout-bums': [
        [
          '2B 2001 Delino Deshields', 'LF 2001 Jeffrey Hammonds', 'DH 2000 Jose Canseco', 'SS 2000 Cal Ripken Jr.',
          'RF 2001 Ron Gant', '3B 2000 Todd Zeile', '1B 2000 David Segui', 'C 2001 Sandy Alomar Jr.', 'CF 2000 Stan Javier',
        ],
        [
          '2003 Derek Lowe', '2000 Bobby J. Jones', '2005 C.C. Sabathia', '2000 Brett Tomko', '2000 Darren Dreifort',
          '2000 Doug Brocail', '2000 Dave Veres', '2000 Kevin Appier', '2001 Antonio Alfonseca', '2000 Dennys Reyes',
          '2000 John Johnstone', '2000 Mike Stanley', '2000 Todd Greene',
        ],
      ],
      fireworks: [
        [
          'LF 2001 Tom Goodwin', 'SS 2001 Edgar Renteria', 'DH 2001 Lance Berkman', 'RF 2001 Jermaine Dye', 'C 2000 David Nilsson',
          '1B 2001 Tony Clark', '3B 2001 Corey Koskie', '2B 2000 Miguel Cairo', 'CF 2001 Corey Patterson',
        ],
        [
          '2001 Julian Tavarez', '2000 Scott Elarton', '2001 Juan Guzman', '2002 Josh Fogg', '2000 Aaron Sele',
          '2001 Jose Paniagua', '2001 Mike Holtz', '2001 Tanyon Sturtze', '2001 Jose Santiago', '2000 Roberto Hernandez',
          '2000 Hideo Nomo', '2000 Darryl Hamilton', '2001 Craig Counsell', '2001 Gregg Zaun',
        ],
      ],
    };
    const label = (cardId: string | null) => `${CARDS_BY_ID[cardId as string].year} ${CARDS_BY_ID[cardId as string].name}`;
    for (const [id, [lineup, staff]] of Object.entries(given)) {
      const draft = savedTeamDraft(SAVED_TEAMS_BY_ID[id]);
      expect(draft.lineup.map((e) => `${e.slot} ${label(e.cardId)}`), id).toEqual(lineup);
      expect([...draft.rotation, ...draft.bullpen, ...draft.bench].map(label), id).toEqual(staff);
    }
  });

  it('has the Cornfielders on custom cards, with each chart as printed', () => {
    const draft = savedTeamDraft(SAVED_TEAMS_BY_ID.cornfielders);
    const label = (cardId: string | null) => `${CARDS_BY_ID[cardId as string].year} ${CARDS_BY_ID[cardId as string].name}`;
    expect(draft.lineup.map((e) => `${e.slot} ${label(e.cardId)}`)).toEqual([
      'LF 1995 Jim Eisenreich', '2B 1992 Ryne Sandberg', 'CF 1995 Kirby Puckett', '3B 1994 Bobby Bonilla', '1B 1992 Cecil Fielder',
      'RF 1996 Geronimo Berroa', 'DH 1993 Carlos Baerga', 'C 1993 Kirt Manwaring', 'SS 1989 Shawon Dunston',
    ]);
    expect([...draft.rotation, ...draft.bullpen, ...draft.bench].map(label)).toEqual([
      '1993 Ben McDonald', '1993 Steve Avery', '1993 Mark Langston', '1992 Jack McDowell', '1988 John Smiley',
      '1994 Bobby Ayala', '1994 Kent Mercker', '1995 Paul Assenmacher', '1995 Heathcliff Slocumb', '1991 Dennis Eckersley',
      '1996 Todd Worrell',
    ]);
    // The ranges come out as the cards print them, pop-ups above strikeouts for pitchers.
    const printed = (id: string) => chartRanges(CARDS_BY_ID[id]).map((r) => `${r.from === r.to ? r.from : `${r.from}-${r.to}`} ${r.result}`);
    expect(printed('1992-CU-sandbry01')).toEqual(['1-3 GB', '4-7 BB', '8-14 1B', '15 1B+', '16-17 2B', '18 3B', '19-20 HR']);
    expect(printed('1989-CU-dunstsh01')).toEqual(['1-2 SO', '3-4 GB', '5 FB', '6 BB', '7-14 1B', '15-16 1B+', '17-18 2B', '19 3B', '20 HR']);
    expect(printed('1993-CU-mcdonbe01')).toEqual(['1-3 PU', '4-7 SO', '8-14 GB', '15-17 FB', '18 BB', '19-20 1B']);
    expect(printed('1991-CU-eckerde01')).toEqual(['1-4 PU', '5-10 SO', '11-14 GB', '15-16 FB', '17-19 1B', '20 HR']);
    expect(speedLabel(CARDS_BY_ID['1992-CU-sandbry01'] as HitterCard)).toBe('A');
    expect(speedLabel(CARDS_BY_ID['1994-CU-bonilbo01'] as HitterCard)).toBe('C');
  });

  it('keeps custom cards out of the building pool', () => {
    const pool = new Set(ALL_CARDS.map((c) => c.id));
    const used = new Set(SAVED_TEAMS.flatMap((team) => draftCardIds(savedTeamDraft(team))));
    expect(CUSTOM_CARDS).toHaveLength(21);
    for (const card of CUSTOM_CARDS) {
      expect(card.year, card.id).toBeLessThan(2000);
      expect(card.set, card.id).toBe('CU');
      expect(pool.has(card.id), card.id).toBe(false);
      expect(used.has(card.id), `${card.id} isn't on any saved team`).toBe(true);
    }
  });

  it('cuts later charts off at 20 and keeps those cards out of the building pool', () => {
    const pool = new Set(ALL_CARDS.map((c) => c.id));
    const used = new Set(SAVED_TEAMS.flatMap((team) => draftCardIds(savedTeamDraft(team))));
    for (const card of OTHER_YEAR_CARDS) {
      expect(card.year).toBeGreaterThan(2001);
      expect(pool.has(card.id)).toBe(false);
      expect(used.has(card.id), `${card.id} isn't on any saved team`).toBe(true);
      const ranges = chartRanges(card);
      expect(ranges[0].from, card.id).toBe(1);
      expect(ranges.at(-1)?.to, card.id).toBe(20);
    }
    // Jamie Moyer 2003 homers on 22+, which a d20 never reaches.
    expect(CARDS_BY_ID['2003-BS-266'].chart.HR).toBeUndefined();
  });

  it('play full games against each other', () => {
    const away = toTeamSetup(savedTeamDraft(SAVED_TEAMS_BY_ID['kraigs-mariners']));
    const home = toTeamSetup(savedTeamDraft(SAVED_TEAMS_BY_ID.timberjacks));
    expect(playGame(away, home, 7).winner).not.toBeNull();
    expect(playGame(home, away, 8).winner).not.toBeNull();
    // Timberjacks open with Mulder, a lefty, so Curtis plays left for the Chads.
    const chads = toTeamSetup(applyPlatoons(savedTeamDraft(SAVED_TEAMS_BY_ID['hanging-chads']), 'L'));
    expect(chads.lineup.at(-1)?.cardId).toBe('2000-BS-298');
    expect(playGame(chads, home, 9).winner).not.toBeNull();
    const wiffle = toTeamSetup(savedTeamDraft(SAVED_TEAMS_BY_ID.wiffleballers));
    expect(playGame(wiffle, chads, 10).winner).not.toBeNull();
    const [peace, bombers, grays] = ['peacemakers', 'front-street-bombers', 'homestead-grays'].map((id) => toTeamSetup(savedTeamDraft(SAVED_TEAMS_BY_ID[id])));
    expect(playGame(peace, bombers, 11).winner).not.toBeNull();
    expect(playGame(grays, peace, 12).winner).not.toBeNull();
    expect(playGame(bombers, grays, 13).winner).not.toBeNull();
    const added = ['aviators', 'railroaders', 'big-ws', 'ninja-turtles', 'hot-gloves', 'swashbucklers', 'los-gatos', 'pachyderms', 'upper-deckers', 'cracker-jax', 'interstellars', 'dinos', 'smoke-jumpers'].map((id) => toTeamSetup(savedTeamDraft(SAVED_TEAMS_BY_ID[id])));
    added.forEach((team, i) => expect(playGame(team, added[(i + 1) % added.length], 14 + i).winner, String(i)).not.toBeNull());
    const [paras, trout, fireworks] = ['paratroopers', 'trout-bums', 'fireworks'].map((id) => toTeamSetup(savedTeamDraft(SAVED_TEAMS_BY_ID[id])));
    expect(playGame(paras, trout, 27).winner).not.toBeNull();
    expect(playGame(trout, fireworks, 28).winner).not.toBeNull();
    expect(playGame(fireworks, paras, 29).winner).not.toBeNull();
    const corn = toTeamSetup(savedTeamDraft(SAVED_TEAMS_BY_ID.cornfielders));
    expect(playGame(corn, fireworks, 30).winner).not.toBeNull();
    expect(playGame(trout, corn, 31).winner).not.toBeNull();
  });
});

describe('positions', () => {
  it('puts real and random teams at the positions on their cards, even with the infield rule', () => {
    const onCard = (draft: ReturnType<typeof emptyDraft> | null, label: string) => {
      for (const entry of draft?.lineup ?? []) {
        expect(cardFieldingAt(CARDS_BY_ID[entry.cardId as string] as HitterCard, entry.slot), `${label} ${entry.slot}`).not.toBeNull();
      }
    };
    for (const year of YEARS) for (const team of TEAMS) onCard(realTeamDraft({ year, code: team.code }), `${year} ${team.code}`);
    for (let seed = 1; seed <= 20; seed++) onCard(autoFill(emptyDraft('Random'), seededRandom(seed)), `random ${seed}`);
    const yankees = realTeamDraft({ year: 2001, code: 'NYY' });
    const slotOf = (name: string) => yankees?.lineup.find((e) => CARDS_BY_ID[e.cardId as string].name === name)?.slot;
    expect([slotOf('Derek Jeter'), slotOf('Tino Martinez')]).toEqual(['SS', '1B']);
  });
});

describe('teams saved in the browser', () => {
  it('rebuilds a saved team from its current version, keeping its name', () => {
    // Saved before Mulder's card changed, then renamed.
    const old = savedTeamDraft(SAVED_TEAMS_BY_ID.timberjacks);
    old.name = 'Lumberjacks';
    old.rotation[0] = '2004-BS-247';
    const restored = restoreDraft(old);
    expect(restored.rotation[0]).toBe('2004-PR-31');
    expect(restored.name).toBe('Lumberjacks');
    expect(draftIssues(restored)).toEqual([]);
  });

  it('leaves an empty spot for a card that no longer exists instead of breaking', () => {
    const built = { ...draftFromPreset({ year: 2001, code: 'NYY' }), capExempt: false };
    built.lineup[0] = { ...built.lineup[0], cardId: 'gone' };
    built.rotation[1] = 'gone';
    built.bullpen = ['gone', ...built.bullpen];
    built.bench = ['gone', ...built.bench];
    const restored = restoreDraft(built);
    expect(restored.lineup[0].cardId).toBeNull();
    expect(restored.rotation[1]).toBeNull();
    expect(restored.bullpen).not.toContain('gone');
    expect(restored.bench).not.toContain('gone');
    expect(() => draftCost(restored)).not.toThrow();
    expect(draftIssues(restored).length).toBeGreaterThan(0);
  });
});

describe('the point cap', () => {
  it('lets a team you built go over it', () => {
    const built = { ...draftFromPreset({ year: 2001, code: 'NYY' }), capExempt: false };
    expect(draftCost(built)).toBeGreaterThan(POINT_CAP);
    expect(draftIssues(built)).toEqual([]);
  });

  it('still fills every open spot when the team is already over it', () => {
    const built = { ...draftFromPreset({ year: 2001, code: 'NYY' }), capExempt: false };
    built.lineup = built.lineup.map((entry, i) => (i < 2 ? { ...entry, cardId: null } : entry));
    const filled = autoFill(built, seededRandom(3));
    expect(filled.lineup.every((entry) => entry.cardId)).toBe(true);
    expect(draftIssues(filled)).toEqual([]);
  });
});
