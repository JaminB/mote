# VPNs and your home network

Turn on the setting below in the VPN app, on **each** device that has a VPN on. Put the devices on the same Wi-Fi, not a guest Wi-Fi. Then, in Mote, open **devices**, then **libraries**, and open the other Mote: when its list shows, they reach each other, and "not answering" means they still do not, so press **try again**.

For a phone that is a [remote](remotes.md), the test is whether the remote connects.

## What the setting opens

Other devices on the same network can then reach this one as they can without a VPN. That is what you want at home. **Turn it off again on public Wi-Fi**, or on any network you do not trust.

If it still does not work, turn the VPN off and on again after changing the setting, and see [VPNs, kill switches and Tailscale](troubleshooting.md#vpns-kill-switches-and-tailscale).

## About these steps

The steps come from each maker's own help pages or published source code, read in January 2027. **None of them was tried with Mote.** VPN apps change, so a name may be different in your version: follow the link then. Where we found no official instructions, we give none. Where a help site refuses automated reading, we say that it could not be read: there may well be instructions in it. The apps are in alphabetical order.

Mote has no app for iPhone and iPad. The iPhone steps matter only when the phone is a remote.

## Android's own VPN setting

This is a setting of the phone, beside the settings of any VPN app.

1. Open the phone's Settings, then **Network & internet**, then **VPN**. If you cannot find it, search the settings for "VPN".
2. Beside your VPN, tap the settings button.
3. Look for **Block connections without VPN**, and turn it off if devices at home still do not answer.

Android blocks all traffic that does not go through the VPN while that is on. Google's pages do not say what this does to your home network. Some VPN makers say of their own apps that home devices cannot be reached while it is on. **Always-on VPN**, where your phone offers it, keeps the VPN running. Google's help says it is missing for a VPN set up through an app; its developer pages describe it for VPN apps.

Phones differ in where these are. Sources, checked January 2027: [Android help](https://support.google.com/android/answer/9089766), [Android's developer pages](https://developer.android.com/develop/connectivity/vpn).

## AirVPN (Eddie)

- **Windows, macOS, Linux:** this matters only while **Network Lock** is on. Open **Preferences**, then **Network Lock**, tick **Allow lan/private** and press **Save**. It is on by default.
- **Android:** open **Settings**, and under **System** turn on **Exclude local networks from the VPN**. It is off by default.
- **iPhone:** we found no official instructions.

[AirVPN's page on Network Lock](https://eddie.website/support/network-lock/) and the [source of its Android app](https://gitlab.com/AirVPN/EddieAndroid), checked January 2027.

## Cloudflare WARP (1.1.1.1)

We found no official instructions for this on any system in the [pages for the home app](https://developers.cloudflare.com/warp-client/), checked January 2027.

## CyberGhost

We give no steps: [CyberGhost's help](https://support.cyberghostvpn.com/hc/en-us) refuses automated reading, so we could not read it (January 2027).

## ExpressVPN

- **Windows, macOS, Linux:** disconnect the VPN first. Open **Settings**, then **Internet Kill Switch**, and under **LAN** turn on **Allow access to devices on local network**. It is allowed by default.
- **Android:** ExpressVPN says its **Internet Kill Switch** does not stop access to your home network there. We found no setting to change.
- **iPhone:** open **Settings**, then **Internet Kill Switch**, and leave **Advanced Kill Switch** off: ExpressVPN says turning it on turns off local network access. If you pressed **Disable and reconnect** at an **Unsecured Wi-Fi detected** notice, turn **Allow access to devices on local network** on again.

[ExpressVPN on the kill switch](https://www.expressvpn.com/support/knowledge-hub/internet-kill-switch/), [on reaching local devices](https://www.expressvpn.com/support/troubleshooting/restore-lan-access/), on [the leak its iPhone app guards against](https://www.expressvpn.com/support/troubleshooting/expressvpns-response-to-tunnelcrack-vulnerability/) and on [its iPhone notices](https://www.expressvpn.com/support/troubleshooting/prevent-ios-leaks/), checked January 2027.

## hide.me

We give no steps: hide.me's help pages do not accept automated reading, so we did not use them. Look in [hide.me's help](https://hide.me/en/help/) (January 2027).

## IVPN

- **Windows, macOS, Linux:** open **Settings**, then **IVPN Firewall**, and tick **Allow LAN traffic when IVPN Firewall is enabled** and **Allow Multicast when LAN traffic is allowed**. Without them the firewall blocks your home network. In a terminal: `ivpn firewall -lan_allow`.
- **Android:** disconnect the VPN, then in the app's settings turn on **Bypass VPN for local networks**. It is off by default.
- **iPhone:** in **Settings**, then **Advanced**, leave **Block LAN traffic** off, as it is by default.

[IVPN's help](https://www.ivpn.net/knowledgebase/troubleshooting/i-cannot-access-devices-on-my-local-network-why/), [its command line page](https://www.ivpn.net/knowledgebase/general/command-line-client-faq/), and for phones its source code: [Android](https://github.com/ivpn/android-app), [iPhone](https://github.com/ivpn/ios-app). Checked January 2027.

## Mullvad

- **Windows, macOS, Linux:** open **Settings**, then **VPN settings**, and turn on **Local network sharing**. It is off by default. In a terminal: `mullvad lan set allow`.
- **Android:** open **Settings**, then **VPN settings**, and turn on **Local network sharing**. Mullvad says it does not work while Android's **Block connections without VPN** is on.
- **iPhone:** Mullvad says home devices are reachable unless **Force all apps** is on. If it is on, also turn on **Local network sharing** under **Force all apps**. The VPN connection restarts.

Mullvad's guides for [computers](https://mullvad.net/en/help/using-mullvad-vpn-app), [Android](https://mullvad.net/en/help/using-mullvad-vpn-on-android), [iPhone](https://mullvad.net/en/help/using-mullvad-app-on-ios) and the [terminal](https://mullvad.net/en/help/how-use-mullvad-cli), checked January 2027.

## NordVPN

- **Windows:** press the profile icon, then **Settings**, then **VPN connection**, and turn off **Stay invisible on LAN**.
- **macOS:** open **Settings**, then **General**, turn off **Stay invisible on a local network**, and press **Reconnect**. (NordVPN's page shows how to turn it on; turning it off is the reverse.)
- **Linux:** in a terminal, run `nordvpn set lan-discovery enable`. NordVPN says that in version 4.5.0 of its Linux app, traffic from your home network through a connected computer is blocked by default.
- **Android:** open the **Profile** menu, then **Settings**, then **Local network discovery**, and turn it on.
- **iPhone:** open the **Profile** menu, then **Settings**, then **Local network discovery**, and turn off **Stay invisible on a local network**.

NordVPN says **Stay invisible on a local network** [protects against ways of leaking VPN traffic](https://support.nordvpn.com/hc/en-us/articles/25202605194257-Invisibility-on-a-local-network-why-we-had-to-build-a-broken-feature) on a hostile network, which it says affect its macOS and iPhone apps, so turn it on again away from home.

NordVPN's pages for [Windows](https://support.nordvpn.com/hc/en-us/articles/19920409516945-I-can-t-use-my-Wi-Fi-printer-while-connected-to-NordVPN-on-Windows), [macOS](https://support.nordvpn.com/hc/en-us/articles/20225371443345-Staying-invisible-on-unsafe-local-networks-on-macOS), [Linux](https://support.nordvpn.com/hc/en-us/articles/20196094470929-How-to-install-the-NordVPN-app-on-Linux-distributions) and [phones](https://support.nordvpn.com/hc/en-us/articles/48351729193745-How-do-I-use-CarPlay-Android-Auto-or-cast-while-connected-to-NordVPN), checked January 2027.

## OpenVPN

**OpenVPN Connect:**

- **Android:** open the menu, then **Settings**, and turn on **Allow LAN Access** (listed under the advanced settings).
- **Windows, macOS, iPhone:** the settings pages list no setting for the home network.

**OpenVPN for Android** (another app): edit the profile, open **Routing**, and tick **Bypass VPN for local networks**.

**With a profile file, on any computer:** the word `block-local` on a `redirect-gateway` line (for example `redirect-gateway def1 block-local`), in the file or sent by the server, blocks your home network. If it is in the file, you can take that word out. If the server sends it, ask whoever runs the server.

Sources, checked January 2027: OpenVPN Connect's settings pages for [Android](https://openvpn.net/connect-docs/app-settings-android/), [iPhone](https://openvpn.net/connect-docs/app-settings-ios/), [Windows](https://openvpn.net/connect-docs/app-settings-windows/) and [macOS](https://openvpn.net/connect-docs/app-settings-macos/); OpenVPN's [manual on network options](https://github.com/OpenVPN/openvpn/blob/master/doc/man-sections/vpn-network-options.rst); the [source of OpenVPN for Android](https://github.com/schwabe/ics-openvpn).

## Private Internet Access

- **Windows, macOS, Linux:** press the three dots, then **Settings**, then **Network**, and turn on **Allow LAN Traffic**. It is on by default.
- **Android:** open the menu, then **Settings**, then **Networks**, and turn on **Allow LAN Traffic**.
- **iPhone:** we found no such setting in the app's source code.

PIA's source code for [computers](https://github.com/pia-foss/desktop), [Android](https://github.com/pia-foss/mobile-android) and [iPhone](https://github.com/pia-foss/mobile-ios), checked January 2027. [PIA's help](https://helpdesk.privateinternetaccess.com/hc/en-us) refuses automated reading, so we could not read it.

## Proton VPN

Proton says this setting is for paid plans, and is on by default.

- **Windows:** open **Settings**, then **Connection**, then **Advanced settings**, turn on **Allow LAN connections** and press **Apply**.
- **macOS:** in the menu bar open **Settings…**, then **Connection**, and turn on **Allow LAN connections**. Let it reconnect.
- **Linux:** Proton says home connections are allowed by themselves with a paid plan.
- **Android:** open **Settings**, then **Connection**, then **Advanced settings**, then **LAN connections**, and turn it on. Let it reconnect.
- **iPhone:** open **Settings**, then **Connection**, and turn on **Allow LAN connections**. Let it reconnect.

[Proton's page on LAN connections](https://protonvpn.com/support/lan-connections), checked January 2027.

## Surfshark

- **Windows:** press the gear, then **VPN settings**, and under **Advanced Security** turn off **Invisible on LAN**.
- **macOS:** press the cogwheel, then **VPN settings** (one of Surfshark's pages says **Advanced settings** under it), and turn off **Invisible on LAN**.
- **Linux:** we found no official instructions.
- **Android:** open **Settings**, then **VPN settings**, then **Advanced settings**, and turn on **Discover on LAN**.
- **iPhone:** open **Settings**, then **VPN settings**, and turn off **Invisible on LAN** (one of Surfshark's pages puts it under **Advanced settings** there).

Surfshark's pages on [Windows](https://support.surfshark.com/hc/en-us/articles/41820714756882-How-to-customize-your-Surfshark-settings-on-Windows), [macOS](https://support.surfshark.com/hc/en-us/articles/360022825034-How-to-set-up-Surfshark-VPN-on-macOS), [Android](https://support.surfshark.com/hc/en-us/articles/40576738905746-How-to-customize-your-Surfshark-settings-on-Android), [iPhone](https://support.surfshark.com/hc/en-us/articles/39160610181266-How-do-I-use-CarPlay-Android-Auto-or-cast-while-connected-to-Surfshark-VPN) and [Invisible on LAN](https://support.surfshark.com/hc/en-us/articles/36162255549074-What-should-you-know-about-Invisible-on-LAN-and-its-limitations), checked January 2027.

## TunnelBear

- **iPhone:** TunnelBear says **VigilantBear** blocks local network traffic there, so turn it off.
- **Windows, macOS, Android:** we give no steps: [TunnelBear's help](https://help.tunnelbear.com/hc/en-us) refuses automated reading, so we could not read it.

[TunnelBear's blog on a VPN weakness](https://www.tunnelbear.com/blog/tunnelvision-a-newly-identified-vpn-vulnerability/) (May 2024), checked January 2027.

## Windscribe

- **Windows, macOS, Linux, Android:** open **Preferences** (the menu button at the top left), then **Connection**, and turn on **Allow LAN Traffic**. Then reconnect the VPN.
- **Android:** Windscribe also says that Android's **Block connections without VPN** must be off.
- **iPhone:** open **Preferences**, then **Connection**, and turn on **Allow LAN Traffic**. It is off by default. We read this in the app's source code; one of Windscribe's help pages still says the iPhone app does not have it.

The setting is off by default on computers. Choosing an **Always On** mode of the Windscribe firewall turns it off; you can turn it on again after a warning.

Windscribe's pages on [the setting](https://windscribe.com/knowledge-base/articles/what-does-%22allow-lan-traffic%22-do), [when devices are not reached](https://windscribe.com/knowledge-base/articles/i-can%27t-connect-to-other-devices-on-my-network-when-the-vpn-is-on), [LAN traffic](https://windscribe.com/features/lan-traffic) and its source code for [computers](https://github.com/Windscribe/Desktop-App) and [iPhone](https://github.com/Windscribe/iOS-App), checked January 2027.

## WireGuard

The WireGuard app has no single setting. What goes into the tunnel is the line **Allowed IPs** in your tunnel's settings. `0.0.0.0/0` means everything.

- **Windows:** edit the tunnel and untick **Block untunneled traffic (kill-switch)**. The box shows for a tunnel with one peer and `0.0.0.0/0` or `::/0`. While it is ticked, everything outside the tunnel is blocked, your home network too. Unticked, the app writes the same range as two halves, and Windows handles your home network as usual.
- **macOS, Android, iPhone:** edit the tunnel and turn on **Exclude private IPs**. It shows for a tunnel with one peer and `0.0.0.0/0`, and takes home addresses out of the tunnel.
- **Linux (`wg-quick`):** your home network normally stays reachable also with `0.0.0.0/0`. A kill switch of your own, such as the `PostUp` lines in the manual, blocks it.

Home addresses that you list in **Allowed IPs** yourself go into the tunnel.

WireGuard's pages on [Windows](https://github.com/WireGuard/wireguard-windows/blob/master/docs/netquirk.md), on [routing on Linux](https://www.wireguard.com/netns/), the [Android](https://github.com/WireGuard/wireguard-android) and [Apple](https://github.com/WireGuard/wireguard-apple) source code, and [`wg-quick`](https://git.zx2c4.com/wireguard-tools/about/src/man/wg-quick.8), checked January 2027.

## Another app

Look in its settings for words such as "LAN", "local network" or "invisible", and check its kill switch.
