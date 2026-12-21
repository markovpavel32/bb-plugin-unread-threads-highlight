# Unread Threads Highlight

Marks unread threads in bb's sidebar with a flat tint and a slowly pulsing
accent bar, and accents project headers that still hold unread threads — so a
collapsed project does not hide them.

## Why it works this way

bb has no slot for decorating a thread row. `experimental_threadRowMetadata`
only fills the metadata line (and only after the user turns Metadata rows on),
and `experimental_setThreadRowStatus` replaces the row's own status glyph. So
the plugin leaves bb's row markup alone and adds two attributes to it:

- `data-bb-unread` on a row whose `data-sidebar-thread-id` is unread,
- `data-bb-unread-group="<count>"` on the project header that owns them.

`data-sidebar-thread-id` is bb's documented row contract (bb's own thread
shortcuts find rows through it), which is why both bb's thread list and the
bb-sidebar replacement list work without a per-plugin adapter.

Files:

- `app.tsx` — a content script owns the stylesheet (app-shell CSS has to live
  outside the plugin's own DOM scope), and an app-wide overlay reads
  `experimental_useSidebarThreads()` and keeps the attributes in sync. A
  `MutationObserver` covers windowed-list recycling, expanding and collapsing.
- `server.ts` — lifecycle logging only; all state is client-side.

Styling uses bb tokens only: `--attention` for the accent, the row keeps its own
hover and selected backgrounds (the tint is a `background-image`, so it never
fights them). `prefers-reduced-motion: reduce` keeps the tint and drops the
animation.

Cheap on purpose: the row itself has no animation, only the accent bar's opacity
moves (a compositor-only change), and the `MutationObserver` reacts just to
mutations that touch `[data-sidebar-thread-id]`, `[data-sidebar-project-id]` or
`[data-reorder-unit]` — flagged rows are addressed by element, so a sidebar
change never costs a document-wide query.

## Build

```sh
npm install
bb plugin build
bb plugin install . --yes
```

Or install the published release directly:

```sh
bb plugin install git:https://github.com/markovpavel32/bb-plugin-unread-threads-highlight.git
```
