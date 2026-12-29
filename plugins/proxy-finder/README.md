# Proxy Finder

Looks for free SOCKS5 proxies at a press. It reads four public lists, has your bridge try up to 200 of the addresses, and shows those that
passed. One that passed twice, ten minutes apart, and is fast enough can be used; Mote asks you first, in its own words.

A free proxy is a stranger's computer. "Not caught tampering" does not mean safe: a test cannot see whether its operator keeps a
record, or behaves otherwise later.

## What it contacts

Nothing before you press **find proxies**. Then:

* `raw.githubusercontent.com` and `api.proxyscrape.com`, for the lists, each at most once an hour, whatever it answered. One that gave no answer at all, because
  you are offline for example, can be asked again a minute later;
* through your bridge, the listed addresses, at most 200 a press. From that press on, those that passed are
  tried again every 10 minutes for as long as Mote stays open;
* `mote.watch` and `one.one.one.one`, only through a proxy that is being tried.

It needs a bridge that can try proxies, on the computer you use Mote on. While a VPN or a proxy is set, nothing is tried.

## How it chooses

Every number and list is in `method.json`. The code follows it, and the page "how these are chosen" is made from it.

The lists are those of [monosans](https://github.com/monosans/proxy-list), [ProxyScrape](https://proxyscrape.com/free-proxy-list),
[iplocate](https://github.com/iplocate/free-proxy-list) and [proxifly](https://github.com/proxifly/free-proxy-list).

## Tests

`npx vitest run plugins/proxy-finder`. The files in `fixtures/` have the form of the lists, with addresses that belong to nobody.
