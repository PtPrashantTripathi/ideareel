# The Grandfather Paradox

> Two friends argue over whether you could really stop your own grandfather.

Idea: two friends, Juno and Kai, argue whether the grandfather paradox is real | Ask: about 75 seconds

Style cartoon, mood playful, palette pal.paper. Target 75 s. 8 scenes, 171 spoken words, about 55 s of speech.

## Cast

| id | name | role | character | variant | voice |
|---|---|---|---|---|---|
| narr | Narrator | narrator | none | - | voice.narrator_m |
| juno | Juno | actor | char.juno | default | voice.narrator_f |
| kai | Kai | actor | char.kai | default | voice.deep_m |

## s1: hook (bg.abstract, tr.cut, energy high, about 7 s, 21 words)

Takeaway: Going back to stop your own grandfather breaks the universe.

### s1.1: tpl.title, camera cam.hold on full, hold 0 ms

| slot | text |
|---|---|
| title | The Grandfather Paradox |
| subtitle | Two friends, one very loud argument |

1. **narr**: Go back in time and **[a1 stop]** your own grandfather from having kids. *(pause 500 ms)*
2. **narr**: **[a2 Juno]** and Kai are about to argue about it. *(pause 800 ms)*

Beats:
- a1 -> emphasize title pulse (on)
- a2 -> reveal subtitle (lead)

## s2: dialogue (bg.paper, tr.fade, energy mid, about 7 s, 22 words)

Takeaway: Going back to stop your grandfather erases the traveller.

### s2.1: tpl.dialogue_two, camera cam.hold on full, hold 0 ms

| slot | text |
|---|---|
| lower_third | Thought experiment |

Actors: juno (left, pose.talk, expr.happy), kai (right, pose.idle, expr.neutral)

1. **juno**: Go back and **[a1 stop]** your grandparents meeting. *(pause 250 ms)*
2. **kai**: Then you are **[a2 never]** born, so you never go back. *(pause 250 ms)*
3. **juno**: **[a3 Paradox!]** Time travel is impossible. *(pause 500 ms)*

Beats:
- start -> look kai left (on)
- a1 -> expr juno expr.thinking (lead)
- a2 -> expr kai expr.smug (on)
- a3 -> emote juno emote.exclaim (on)

### s2.2: tpl.reaction, camera cam.drift on full, hold 2000 ms

| slot | text |
|---|---|
| label | Not so fast |

Actors: kai (center, pose.hips, expr.smug)

*(silent shot)*

Beats:
- start -> pose kai pose.shrug (on)
- end -> emote kai emote.idea (after)

## s3: explain (bg.grid, tr.cut, energy mid, about 7 s, 21 words)

Takeaway: The paradox is a loop that cancels its own cause.

### s3.1: tpl.callout, camera cam.drift on full, hold 0 ms

| slot | text |
|---|---|
| kicker | The paradox |
| headline | You erase your own cause |
| body | If you were never born, who made the trip? |

1. **narr**: That loop is the **[a1 grandfather]** paradox, an effect that cancels its own cause. *(pause 500 ms)*
2. **narr**: **[a2 Physicists]** have found a few clever ways out. *(pause 800 ms)*

Beats:
- a1 -> emphasize headline highlight (on)
- a2 -> reveal body (lead)

## s4: explain (bg.whiteboard, tr.fade, energy mid, about 7 s, 22 words)

Takeaway: Kai says time simply branches into a new timeline.

### s4.1: tpl.dialogue_two, camera cam.hold on full, hold 0 ms

| slot | text |
|---|---|
| lower_third | Kai's way out |

Actors: juno (left, pose.talk, expr.confused), kai (right, pose.talk, expr.smug)

1. **kai**: Easy. You create a **[a1 new]** timeline, and the old one stays untouched. *(pause 250 ms)*
2. **juno**: **[a2 Cheating!]** **[a3 One]** history just became two. *(pause 250 ms)*
3. **kai**: **[a4 Welcome]** to the multiverse. *(pause 500 ms)*

Beats:
- a1 -> pose kai pose.arms_up (lead)
- a2 -> expr juno expr.angry (on)
- a3 -> point juno at right (on)
- a4 -> emote kai emote.idea (on)

## s5: explain (bg.grid, tr.cut, energy low, about 6 s, 20 words)

Takeaway: Scientists have three popular escape routes.

### s5.1: tpl.bullets, camera cam.drift on full, hold 0 ms

| slot | text |
|---|---|
| title | Three ways out |
| items[1] | The past is fixed (icon.lucide.clock) |
| items[2] | Time branches into new worlds (icon.lucide.globe) |
| items[3] | You were always part of it (icon.lucide.users) |

1. **narr**: Scientists offer three escape routes. *(pause 250 ms)*
2. **narr**: **[a1 One,]** the past is fixed. *(pause 250 ms)*
3. **narr**: **[a2 Two,]** time branches. *(pause 250 ms)*
4. **narr**: **[a3 Three,]** you were always part of it. *(pause 800 ms)*

Beats:
- a1 -> reveal item1 (lead)
- a2 -> reveal item2 (lead)
- a3 -> reveal item3 (lead)

## s6: explain (bg.paper, tr.fade, energy mid, about 7 s, 22 words)

Takeaway: Juno thinks a paradox means the trip cannot happen.

### s6.1: tpl.host, camera cam.hold on full, hold 0 ms

| slot | text |
|---|---|
| headline | My verdict |
| body | A paradox means the trip cannot happen |

Actors: juno (host, pose.talk, expr.happy)

1. **juno**: Okay, here is my honest take. *(pause 250 ms)*
2. **juno**: If a trip creates a **[a1 paradox,]** the trip simply cannot happen. *(pause 500 ms)*
3. **juno**: **[a2 No]** time machine, no problem. *(pause 800 ms)*

Beats:
- start -> look juno viewer (on)
- a1 -> emphasize headline highlight (on)
- a2 -> pose juno pose.shrug (lead)

## s7: dialogue (bg.whiteboard, tr.cut, energy high, about 7 s, 22 words)

Takeaway: Kai offers to ask the grandfather himself.

### s7.1: tpl.dialogue_two, camera cam.drift on full, hold 0 ms

| slot | text |
|---|---|
| lower_third | Settling it |

Actors: juno (left, pose.idle, expr.neutral), kai (right, pose.talk, expr.smug)

1. **kai**: Let's settle this. **[a1 I'll]** go back and ask your grandfather himself. *(pause 250 ms)*
2. **juno**: **[a2 Don't]** you dare! I quite like existing. *(pause 250 ms)*
3. **kai**: **[a3 Relax,]** I'll bring snacks. *(pause 800 ms)*

Beats:
- a1 -> pose kai pose.hips (lead)
- a2 -> pose juno pose.arms_up (on)
- a3 -> expr kai expr.smug (on)

### s7.2: tpl.reaction, camera cam.hold on full, hold 2000 ms

| slot | text |
|---|---|
| label | Please no |

Actors: juno (center, pose.idle, expr.surprised)

*(silent shot)*

Beats:
- start -> expr juno expr.surprised (on)
- end -> emote juno emote.sweat (after)

## s8: outro (bg.abstract, tr.fade, energy mid, about 7 s, 21 words)

Takeaway: The argument stays open: pick a side.

### s8.1: tpl.outro, camera cam.hold on full, hold 0 ms

| slot | text |
|---|---|
| headline | Juno or Kai? |
| sub | Paradox or multiverse |
| cta | Pick your side below |

1. **narr**: So who wins, the **[a1 paradox]** or the multiverse? *(pause 500 ms)*
2. **narr**: Pick a side, and maybe **[a2 do]** not visit your grandfather. *(pause 500 ms)*
3. **narr**: Thanks for watching! *(pause 1200 ms)*

Beats:
- a1 -> emphasize headline pulse (on)
- a2 -> reveal cta (lead)
