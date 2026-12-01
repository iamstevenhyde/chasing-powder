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
