# TabRunner extension design

## The world

The panel is a work surface beside a real page. Keep it quiet enough that the active conversation and anything that needs a reply are easy to spot. The site can tell the comet story; the extension uses the comet to show where work is happening.

## Surfaces

The panel uses compact rows, plain surfaces and dividers to leave room for the transcript. Settings can use more space, but use the same controls from `src/components/`. Both follow the user's light or dark theme. Use the system typeface so the panel feels at home next to Chrome's controls.

## Brand and state

Use the scales in `src/lib/theme.css`: indigo-tinted neutrals for the surface, emerald for actions and selection, gold for live work and attention. A colored dot never carries a state by itself. Pair it with a word or a recognizable icon. The comet mark starts in `src/shared/logo.ts`; regenerate the assets with `bun run icons`.

## Following a task

Keep actions and plan steps separate. A click on Send does not prove that a message went out. In the chat, show the five most recent actions between messages, with earlier actions one click away. Name the page or control, not what was typed. Put successful page reads under Details. Keep failures visible. The last line names the current action or, between actions, shows the wait time after three seconds.

The plan opens above the composer. Show the number of confirmed steps, mark the current one with an arrow and a word, and leave the others readable. Scroll the list, not the chat, to follow the current step. A collapsed plan still names the current step and the next confirmation. During review, opening instructions must not change a checkbox. Keep amounts, recipients and consequences in view.

## Conversation navigation

A conversation name opens its chat. It never opens a browser tab or changes what the task is doing. Keep the browser tab and stop controls with the task inside the chat. Use a short list of other active chats instead of a second sidebar: it takes less space in a narrow panel and makes it one click to answer a question. Put chats that need a reply first, label the queue in words and keep the full list one click away. Switching is instant; show a loading label only while the transcript is being read. Drafts stay with the chats where they were written.

The floating widget is a shortcut, not a second list on the page. Its main button opens the named chat. When several chats are active, replace the headline with separate counts: needs you first, then working, then queued. Do not count a chat that needs a reply as working. Click the summary to open the same picker in the current window without moving to another browser tab.
