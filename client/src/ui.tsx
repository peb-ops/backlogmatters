import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { MOSCOW, MOSCOW_ABOUT, MOSCOW_LABEL, MUST_SHARE_LIMIT, SIZES, URGENCIES, URGENCY_ABOUT, URGENCY_LABEL } from '../../shared/logic';
import type { Item, Label, Moscow } from '../../shared/types';
import { initials } from './board';

export function Modal(props: { title: string; className?: string; actions?: ReactNode; onClose: () => void; children: ReactNode }) {
  const { onClose } = props;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${props.className ?? ''}`} role="dialog" aria-modal="true" aria-label={props.title}>
        <header>
          <h2>{props.title}</h2>
          {props.actions}
          <button className="ghost" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        {props.children}
      </div>
    </div>
  );
}

export function Field(props: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="field">
      <span>{props.label}</span>
      {props.children}
      {props.hint && <small>{props.hint}</small>}
    </label>
  );
}

/** Points right, and down inside a button with aria-expanded. */
export function Chevron() {
  return (
    <svg className="chevron" aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 2l5 5-5 5" />
    </svg>
  );
}

/** How far a story is, from its tasks. */
const doneCount = (tasks: Item[]) => tasks.filter((t) => t.category === 'done').length;
export const progressText = (items: Item[], noun?: string) =>
  items.length ? `${doneCount(items)} of ${items.length} ${noun ? `${noun} ` : ''}done` : 'No tasks yet';

export function StoryProgress({ tasks }: { tasks: Item[] }) {
  if (!tasks.length) return <span className="muted">{progressText(tasks)}</span>;
  return (
    <div className="progress">
      <span className="num">{progressText(tasks)}</span>
      <div className="meter" aria-hidden="true">
        <div style={{ width: `${(doneCount(tasks) / tasks.length) * 100}%` }} />
      </div>
    </div>
  );
}

export interface MenuOption {
  /** Needed when two options can have the same label. */
  id?: number;
  label: string;
  about?: string;
  className?: string;
  /** Left out for an action, which is never "chosen". */
  checked?: boolean;
  onPick: () => void;
}

/** A button that opens a list of described options. */
export function Menu(props: { name: string; value?: string; className?: string; options: MenuOption[]; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = () => [...root.current!.querySelectorAll<HTMLButtonElement>('[role^=menuitem]')];
  const close = () => {
    setOpen(false);
    trigger.current!.focus();
  };
  useEffect(() => {
    if (open) (items().find((i) => i.getAttribute('aria-checked') === 'true') ?? items()[0]).focus();
  }, [open]);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (!open) return;
    if (e.key === 'Escape') {
      // Only closes the menu, not the dialog or sidebar around it.
      e.preventDefault();
      e.stopPropagation();
      return close();
    }
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1 + list.length, Home: 0, End: list.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    list[to % list.length].focus();
  };

  return (
    <div className="menu" ref={root} onKeyDown={onKeyDown} onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <button
        ref={trigger}
        type="button"
        className={props.className}
        aria-label={props.value === undefined ? props.name : `${props.name}: ${props.value}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {props.children}
      </button>
      {open && (
        // Focusable, because Safari does not focus a clicked button and the menu would close before the click.
        <div className="menu-list" role="menu" aria-label={props.name} tabIndex={-1}>
          {props.options.map((o) => (
            <button
              key={o.id ?? o.label}
              type="button"
              role={o.checked === undefined ? 'menuitem' : 'menuitemradio'}
              aria-checked={o.checked}
              className={o.className}
              onClick={() => {
                close();
                if (!o.checked) o.onPick();
              }}
            >
              <span>
                <strong>{o.label}</strong>
                {o.about && <small>{o.about}</small>}
              </span>
              {o.checked && <span aria-hidden="true">✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function MoscowChip({ moscow }: { moscow: Moscow | null }) {
  return moscow ? (
    <span className={`chip moscow-${moscow}`} title={MOSCOW_ABOUT[moscow]}>
      {MOSCOW_LABEL[moscow]}
    </span>
  ) : (
    <span className="chip muted" title="No MoSCoW category yet">
      –
    </span>
  );
}

/** Assignee initials; the full name is the accessible name and the tooltip. */
export function Avatar({ name }: { name: string }) {
  return (
    <span className="avatar" role="img" title={name} aria-label={`Assigned to ${name}`}>
      {initials(name)}
    </span>
  );
}

/** Up to two label chips, then "+n" with the rest in its tooltip. */
export function LabelChips({ ids, labels }: { ids: number[]; labels: Label[] }) {
  const names = ids.map((id) => labels.find((l) => l.id === id)?.name).filter((n): n is string => !!n);
  if (!names.length) return null;
  const rest = names.slice(2);
  return (
    <span className="labels">
      {names.slice(0, 2).map((n) => (
        <span key={n} className="chip quiet label">
          {n}
        </span>
      ))}
      {rest.length > 0 && (
        <span className="chip quiet label" title={rest.join(', ')} aria-label={`${rest.length} more: ${rest.join(', ')}`}>
          +{rest.length}
        </span>
      )}
    </span>
  );
}

/** Token input: Enter or comma adds a name, × removes one; existing names are suggested. */
export function TokenInput(props: { label: string; values: string[]; suggestions: string[]; onChange: (values: string[]) => void; max: number }) {
  const [text, setText] = useState('');
  const add = () => {
    const name = text.trim().slice(0, 30);
    setText('');
    if (!name || props.values.length >= props.max || props.values.some((v) => v.toLowerCase() === name.toLowerCase())) return;
    // Reuse an existing label's spelling.
    props.onChange([...props.values, props.suggestions.find((s) => s.toLowerCase() === name.toLowerCase()) ?? name]);
  };
  const listId = `tokens-${props.label.replace(/\W/g, '')}`;
  return (
    <div className="tokens">
      {props.values.map((v) => (
        <span key={v} className="chip quiet label">
          {v}
          <button type="button" className="ghost" aria-label={`Remove ${v}`} onClick={() => props.onChange(props.values.filter((o) => o !== v))}>
            ×
          </button>
        </span>
      ))}
      <input
        aria-label={props.label}
        list={listId}
        maxLength={30}
        placeholder={props.values.length >= props.max ? `At most ${props.max}` : props.values.length ? 'Add…' : 'Not set'}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={add}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            add();
          }
        }}
      />
      <datalist id={listId}>
        {props.suggestions
          .filter((s) => !props.values.some((v) => v.toLowerCase() === s.toLowerCase()))
          .map((s) => (
            <option key={s} value={s} />
          ))}
      </datalist>
    </div>
  );
}

export function ErrorNote({ message }: { message: string }) {
  return message ? (
    <p className="error" role="alert">
      {message}
    </p>
  ) : null;
}

export function ScoringText() {
  return (
    <>
      <dl>
        <dt>Priority (MoSCoW)</dt>
        {MOSCOW.map((m) => (
          <dd key={m}>
            <MoscowChip moscow={m} /> {MOSCOW_ABOUT[m]}.
          </dd>
        ))}
        <dd>
          If everything is a Must, nothing is. Keep must-haves to about {MUST_SHARE_LIMIT * 100}% of a release’s capacity so there is room
          for surprises; the Plan page warns when a release goes over.
        </dd>
        <dt>Urgency</dt>
        <dd>
          What waiting costs: {URGENCIES.map((u) => `${URGENCY_LABEL[u]} (${URGENCY_ABOUT[u].toLowerCase()})`).join(', ')}. If you set a due
          date, urgency rises on its own: “Soon” within a month and “Now” within a week.
        </dd>
        <dt>Size</dt>
        <dd>
          How big the work is compared with other items, as a T-shirt size: {SIZES.map((s) => `${s.name} = ${s.points}`).join(', ')} points.
          Sizes are a comparison, not a promise of hours. The Plan page adds the points up against each release’s capacity.
        </dd>
        <dt>Suggested order</dt>
        <dd>
          Must-haves first, then Should, then Could. Within each group, urgent and small items come first: the score is the benefit (priority
          plus urgency) divided by the size, so a higher score means more benefit for less work.
        </dd>
      </dl>
      <p>The suggested order is only advice. The order you drag items into on the Backlog page is the real priority.</p>
    </>
  );
}

export function ScoringHelp() {
  return (
    <details className="help">
      <summary>How priority, urgency, size and the suggested order work</summary>
      <ScoringText />
    </details>
  );
}

/** Empty input means "not set". */
export const toNumber = (s: string): number | null => (s.trim() === '' || Number.isNaN(Number(s)) ? null : Number(s));
