# Streaming between your Motes

When two of your computers run the bridge on the same home network (or over Tailscale), one can play a torrent from what the other already downloaded, instead of fetching all of it from strangers. This page says what each side does and what each learns.

## On the computer that has the files

To let another of your bridges play from this one, allow it first (see bridges nearby in the app's devices view), then tick **can play from here** beside it. It is off for every bridge until you tick it.

While it is ticked and sharing is on, that bridge can ask which pieces of a torrent this computer holds and fetch those pieces, each one whole and checked against the torrent before it is sent. It never gets a private torrent, a link's guest never gets anything this way, and this bridge never starts, fetches or announces anything for it. Untick the box to stop it at its next request.

## On the computer that plays

To play from your other Motes, do nothing: a 0.9 bridge does it on its own, with the setting `fromMotes` on (the default). There is no switch for it on the bridge's page yet; the setting can be changed through the bridge's settings (`PUT /settings`, see [bridge/API.md](../bridge/API.md)).

When you play a torrent, the bridge first asks each bridge that lets it play from there, and whose list names that torrent, which pieces it holds. It waits at most 2 seconds for the answers. If one holds pieces, those come from it; every other piece comes from the swarm as usual, and the torrent is still announced to its trackers and the DHT. If that bridge stops answering, playing goes on from the swarm.

Nothing it sends is trusted: every piece is checked against the torrent before it is used, and checked again before it is written. Pieces from your other Mote count against the **download** limit like any other.

It never asks for a private torrent. Turned off, the bridge stops using your other Motes at once and asks them nothing.

## What the other Mote learns

The bridge that lends learns which of its torrents you play and which pieces you fetch from it. It learns nothing else: not what you watch from the swarm, not your library.

## On the network

The requests go over plain HTTP on your home network or Tailscale, to the address you paired with, never to the internet. The contents are sealed with the pair's own key, so someone who sees the traffic sees that two computers exchange pieces, their numbers and sizes and the timing, but not which torrent.

## Not supported yet

This has been tested only inside the bridge's own tests, on one computer. It has never been run between two real bridges, on a real network, over Tailscale, on macOS or on Android. On macOS, another program on the same computer could make the bridge ask your other Mote for pieces. The peer counts the bridge shows count your other Mote as one peer.
