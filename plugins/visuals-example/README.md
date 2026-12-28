# Music Visuals

Twelve pictures for Mote's music player that move with the sound:

| picture | what it shows |
|---|---|
| rings | rings around a beating centre, over a row of ticks |
| reeds | reeds at night, their height the sound, with fireflies and a moon |
| echo | the song's title and its echoes |
| lanterns | two strings of lanterns around the cover |
| skyline | a city whose windows light up |
| loom | two sets of threads whose pattern shifts with the bass |
| flock | nine birds over the sea |
| stage | the cover in three spotlights |
| abacus | beads that slide along their rods |
| comets | comets with tails as long as their part of the sound is loud |
| hall | a hall of frames, with a door that glows |
| harp | a harp whose strings thicken as they sound |

They take their colours from the song's cover. A song without one works too.

Each file in `scenes/` is one picture, a list of shapes in JSON; there is no code, and the plugin learns nothing about what you
play. The files are also examples to copy: how to write one is in [docs/pictures.md](https://github.com/JaminB/mote/blob/main/docs/pictures.md).

It needs a Mote with plugin API level 9; an older one refuses to install it and says so. It was called Rings and Lanterns
before 1.1.0.
