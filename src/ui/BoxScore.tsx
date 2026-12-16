import { currentBatterId, offenseSide, speedLabel } from '../engine';
import type { GameState, HitterCard, PitcherCard, PitcherLine, Side } from '../engine';
import { battingRows, inningsPitched } from './describe';

const SIDES: Side[] = ['away', 'home'];

const DECISIONS = [
  ['hld', 'H', 'Hold'],
  ['bs', 'BS', 'Blown save'],
  ['w', 'W', 'Win'],
  ['l', 'L', 'Loss'],
  ['sv', 'S', 'Save'],
] as const;

const BATTING_NOTES = [
  ['sf', 'SF', 'Sacrifice flies'],
  ['gidp', 'GIDP', 'Grounded into double plays'],
  ['cs', 'CS', 'Caught stealing'],
] as const;

/**
 * The lines a newspaper prints under a team's batting: who did what, by name,
 * then runners left on base and double plays turned.
 */
function Notes({ state, side }: { state: GameState; side: Side }) {
  const team = state.teams[side];
  const ids = battingRows(state, side).map(({ id }) => id);
  const notes: { key: string; label: string; title: string; text: string }[] = [];
  for (const [key, label, title] of BATTING_NOTES) {
    const names = ids
      .filter((id) => team.batting[id][key] > 0)
      .map((id) => {
        const count = team.batting[id][key];
        return count > 1 ? `${state.cards[id].name} ${count}` : state.cards[id].name;
      });
    if (names.length > 0) notes.push({ key, label, title, text: names.join(', ') });
  }
  notes.push({ key: 'lob', label: 'LOB', title: 'Left on base', text: String(team.lob) });
  if (team.doublePlays > 0) notes.push({ key: 'dp', label: 'DP', title: 'Double plays turned', text: String(team.doublePlays) });
  return (
    <p className="box__notes">
      {notes.map(({ key, label, title, text }) => (
        <span key={key}>
          <abbr title={title}>{label}</abbr>: {text}.
        </span>
      ))}
    </p>
  );
}

/** A pitcher's decisions after his name, the way a newspaper box score prints them: (BS, W). */
function Decisions({ line }: { line: PitcherLine }) {
  const earned = DECISIONS.filter(([key]) => line[key] > 0);
  if (earned.length === 0) return null;
  return (
    <span className="box__decisions">
      {' ('}
      {earned.map(([key, label, title], i) => (
        <span key={key}>
          {i > 0 && ', '}
          <abbr title={title}>{label}</abbr>
        </span>
      ))}
      {')'}
    </span>
  );
}

export function BoxScore({ state }: { state: GameState }) {
  return (
    <div className="box">
      {SIDES.map((side) => {
        const team = state.teams[side];
        return (
          <div key={side} className="box__team">
            <h3>{team.name}</h3>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Batting</th>
                    <th>AB</th>
                    <th>R</th>
                    <th>H</th>
                    <th>2B</th>
                    <th>3B</th>
                    <th>HR</th>
                    <th>RBI</th>
                    <th>BB</th>
                    <th>SO</th>
                    <th>SB</th>
                  </tr>
                </thead>
                <tbody>
                  {battingRows(state, side).map(({ id, pinchHitter }) => {
                    const line = team.batting[id];
                    return (
                      <tr key={id}>
                        <td className={pinchHitter ? 'box__sub' : undefined}>
                          {pinchHitter && <abbr title="Pinch hitter">PH</abbr>} {state.cards[id].name}
                        </td>
                        <td>{line.ab}</td>
                        <td>{line.r}</td>
                        <td>{line.h}</td>
                        <td>{line.doubles}</td>
                        <td>{line.triples}</td>
                        <td>{line.hr}</td>
                        <td>{line.rbi}</td>
                        <td>{line.bb}</td>
                        <td>{line.so}</td>
                        <td>{line.sb}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Notes state={state} side={side} />
            {team.pitchersUsed.length > 0 && (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Pitching</th>
                      <th>IP</th>
                      <th>H</th>
                      <th>R</th>
                      <th>BB</th>
                      <th>SO</th>
                      <th>HR</th>
                    </tr>
                  </thead>
                  <tbody>
                    {team.pitchersUsed.map((id) => {
                      const line = team.pitching[id];
                      return (
                        <tr key={id}>
                          <td>
                            {state.cards[id].name}
                            <Decisions line={line} />
                          </td>
                          <td>{inningsPitched(line.outs)}</td>
                          <td>{line.h}</td>
                          <td>{line.r}</td>
                          <td>{line.bb}</td>
                          <td>{line.so}</td>
                          <td>{line.hr}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function LineupsPanel({ state }: { state: GameState }) {
  const inPlay = state.phase.kind !== 'over';
  const batterId = inPlay ? currentBatterId(state) : null;
  const batting = offenseSide(state);
  return (
    <div className="box">
      {SIDES.map((side) => {
        const team = state.teams[side];
        return (
          <div key={side} className="box__team">
            <h3>{team.name}</h3>
            <ol className="lineup">
              {team.lineup.map((entry, i) => {
                const card = state.cards[entry.cardId] as HitterCard;
                const up = side === batting && entry.cardId === batterId;
                return (
                  <li key={entry.cardId} className={up ? 'is-up' : undefined}>
                    <span className="lineup__order">{i + 1}</span>
                    <span className="lineup__slot">{entry.slot}</span>
                    <span className="lineup__name">{card.name}</span>
                    <span className="lineup__stats">
                      OB {card.onBase} · {speedLabel(card)}
                    </span>
                  </li>
                );
              })}
            </ol>
            <p className="lineup__group">
              <strong>Bench:</strong>{' '}
              {team.bench.length > 0 ? team.bench.map((id) => state.cards[id].name).join(', ') : 'none left'}
            </p>
            <p className="lineup__group">
              <strong>Bullpen:</strong>{' '}
              {team.bullpen.length > 0
                ? team.bullpen
                    .map((id) => {
                      const card = state.cards[id] as PitcherCard;
                      return `${card.name} (C${card.control}, IP ${card.ip})`;
                    })
                    .join(', ')
                : 'none left'}
            </p>
          </div>
        );
      })}
    </div>
  );
}
