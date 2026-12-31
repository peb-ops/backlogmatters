import { useEffect, useState } from 'react';
import { burndown, counted, localDay } from '../../shared/logic';
import type { ItemEvent, Release } from '../../shared/types';
import { api } from './api';
import type { ProjectCtx } from './board';
import { ErrorNote, Modal } from './ui';

const W = 560;
const H = 240;
const PAD = { left: 36, right: 12, top: 12, bottom: 28 };

/** Burndown of one release in a dialog: remaining points per day against the ideal line. */
export function BurndownDialog({ ctx, release, onClose }: { ctx: ProjectCtx; release: Release; onClose: () => void }) {
  const [events, setEvents] = useState<ItemEvent[] | null>(null);
  const [error, setError] = useState('');
  const dated = !!release.startDate && !!release.endDate;
  useEffect(() => {
    if (dated) api<ItemEvent[]>('GET', `/projects/${ctx.board.project.id}/releases/${release.id}/history`).then(setEvents, (e) => setError(e.message));
  }, [release.id, dated]);

  const today = localDay(Date.now());
  const points = events && burndown(release, ctx.board.items, events, today);
  const unsized = counted(ctx.board.items, ctx.board.items).filter((i) => i.releaseId === release.id && i.effort == null).length;
  return (
    <Modal title={`Burndown: ${release.name}`} onClose={onClose}>
      {!dated ? (
        <p>Set start and end dates on the Plan page to see a burndown.</p>
      ) : error ? (
        <ErrorNote message={error} />
      ) : !points ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          {points[0].remaining == null ? (
            <p>The sprint starts on {release.startDate}.</p>
          ) : (
            <Chart points={points} today={today} />
          )}
          {unsized > 0 && (
            <p className="muted">
              {unsized} item{unsized === 1 ? ' has' : 's have'} no size and count as 0 points.
            </p>
          )}
        </>
      )}
    </Modal>
  );
}

function Chart({ points, today }: { points: NonNullable<ReturnType<typeof burndown>>; today: string }) {
  const max = Math.max(1, ...points.map((p) => Math.max(p.remaining ?? 0, p.ideal)));
  const x = (i: number) => PAD.left + (i * (W - PAD.left - PAD.right)) / (points.length - 1);
  const y = (v: number) => PAD.top + (1 - v / max) * (H - PAD.top - PAD.bottom);
  const line = (vals: (number | null)[]) =>
    vals.flatMap((v, i) => (v == null ? [] : [`${i && vals[i - 1] != null ? 'L' : 'M'}${x(i)},${y(v)}`])).join(' ');
  const known = points.filter((p) => p.remaining != null);
  const last = known[known.length - 1];
  const daysLeft = points.filter((p) => p.date > today).length;
  const todayIndex = points.findIndex((p) => p.date === today);
  const ticks = [0, Math.round(max / 2), max];
  const label = `${last.remaining} of ${points[0].remaining} points remaining, ${daysLeft} day${daysLeft === 1 ? '' : 's'} left`;

  return (
    <figure className="burndown">
      <div className="legend">
        <span className="key actual" /> Remaining <span className="key ideal" /> Ideal
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        {ticks.map((t) => (
          <g key={t}>
            <line className="grid" x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} />
            <text className="axis" x={PAD.left - 6} y={y(t) + 4} textAnchor="end">
              {t}
            </text>
          </g>
        ))}
        {[0, points.length - 1].map((i) => (
          <text key={i} className="axis" x={x(i)} y={H - 8} textAnchor={i ? 'end' : 'start'}>
            {/* The first point is the total at the start of the first day. */}
            {points[i ? i : 1].date.slice(5)}
          </text>
        ))}
        {todayIndex >= 0 && <line className="today" x1={x(todayIndex)} x2={x(todayIndex)} y1={PAD.top} y2={H - PAD.bottom} />}
        <path className="ideal" d={line(points.map((p) => p.ideal))} />
        <path className="actual" d={line(points.map((p) => p.remaining))} />
        {known.map((p) => (
          <circle key={p.date} className="actual-dot" cx={x(points.indexOf(p))} cy={y(p.remaining!)} r={3} />
        ))}
        {/* Hover targets, wider than the marks: one per day, with a native tooltip. */}
        {points.map((p, i) => (
          <rect key={p.date} className="hit" x={x(i) - 8} y={PAD.top} width={16} height={H - PAD.top - PAD.bottom}>
            <title>{`${p.date}: ${p.remaining ?? '–'} remaining, ideal ${p.ideal}`}</title>
          </rect>
        ))}
      </svg>
      <figcaption>{label}</figcaption>
      <table className="sr-only">
        <caption>Remaining points by day</caption>
        <thead>
          <tr>
            <th>Day</th>
            <th>Remaining</th>
            <th>Ideal</th>
          </tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr key={p.date}>
              <td>{p.date}</td>
              <td>{p.remaining ?? '–'}</td>
              <td>{p.ideal}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
