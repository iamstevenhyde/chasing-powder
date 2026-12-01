# three.js prototype: improvement loops

Branch `threejs-proto`. Compare with `team.html?mtnDemo=s1&mtnStill=1&mtnPreview=1&renderer=three` vs the same URL without `renderer=three`.
Shots: `python shoot.py loopN` (Playwright, real GPU via ANGLE d3d11; swiftshader timed out). Judge: a fresh Sonnet subagent each loop that did not write the code.

## Setup (before loop 1)
- `mountain-three.js` reuses every vertex from `MountainGLRaw.exportCPU()` (same seeded builders), so geometry is identical by construction.
- Bugs fixed on the way: missing `THREE.SRGBToLinear` in r170; back-face culling hid ribbons, pond and the "50" board (raw GL never culls); three's back-face normal flip darkened ribbons (patched to the stored normal like raw GL).

## Loop 1 (judge: three not yet better)
Scores gl/three: phone 6/6, mountain 7/6, props 7/7, light 7/6, paper 7/6.
Worst: hard dark shadow wedges, stair-stepped peak rock, dark faceted base, flat sky with clipped clouds, phone crop.
Fixes: shade 0.5 to 0.36, PCF radius 7, toon band 0.5 to 0.25, lighter hemisphere ground, more sky grain, warmer horizon, smaller inset clouds, portrait camera pull-back.

## Loop 2 (judge: desk modest win, phone regression)
Scores gl/three: phone 7/4, mountain 7/7, props 8/7, light 6/7, paper 6/7.
Worst: phone pull-back far too strong (props become specks), muddy peak staining, weak grounding, flat powder fog.
Fixes: pull-back capped at 1.4x, target lowered; terrain shader warms and lifts dark rock; shade 0.44 for grounding; powder fog thinned.

## Loop 3 (judge: three slightly better overall)
Scores gl/three: phone 5/6, mountain 7/7, props 7/7, light 6/7, paper 8/6.
Still worse than gl: paper grain and painterly clouds (gl's sky shader is richer), drought sky richness. Both: muddy ridge smears, no contact shadows.
Not fixed (left for next loop): port gl's sky shader (fbm clouds, screen grain) into a three ShaderMaterial background; blob contact shadows; phone fit by island width; NaN bounding-sphere warning from one transient buffer.

## Loops 4-9 (three is now the default; ?renderer=gl falls back)
- Loop 4: YES. three >= gl everywhere (desk 8/7 typical, phone 6/4). Fixes before it: three default, gl sky shader ported, NaN bounds fixed, cooler rock, blob contact shadows, screen grain, phone fit by width.
- Loop 5: NO. Worse only phone maxed_powder (6 vs 6.5): flakes clumped. Island whole but small on phones.
- Loop 6: NO. Worse only desk s3_drought (7 vs 8): grey rock cancelled the drought warmth.
- Loop 7: NO. All phone states worse: this judge wanted bigger props over a whole island (3 vs 7-8).
- Loop 8: NO. Phone s1, drought, maxed, powder worse on prop size; desk drought equal.
- Loop 9: NO. Worse only phone s3_drought (6 vs 6.5): flat tan sky, empty band below island. Desk drought and phone maxed equal; all else three better.
- Phone framing flip-flopped between judges (whole island vs readable props); settled on pull-back cap 1.3.
- Not merged: loop 9 judge has phone s3_drought worse. Left: painterly drought clouds on phone, empty band under the island on phone, mild right-ridge smudge, faceted plinth seam.

## Loops 10-13 (merged after 13)
- Fixes: bluer drought sky top with a sqrt gradient, a textured dusty fill below the island, a later and thinner drought fog, a phone target that sits the island lower, darker rock, warmer drought rock.
- Loop 10: NO (desk drought 6/7, desk maxed 7/8). Loop 11: NO (desk bare 7/8, desk drought 7/8). Loop 12: NO (desk drought 6/7).
- Loop 13: YES. Three/gl scores. Desk: bare 8/7, s1 8/7, drought 7/7, maxed 8/7, powder 8/7. Phone: bare 8/6, s1 8/6, drought 7/6, maxed 8/6, powder 8/6.
- Left: a tan band in the drought sky, glare on the white cliff, empty phone margins, the right-ridge smudge and the plinth seam (neither targeted directly).
