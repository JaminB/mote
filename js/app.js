import * as engine from './engine.js'
import * as lib from './library.js'
import { parseMagnet, trackersTold, copyOf, decodeShare, decodeLink, makeShareUrl, netLink, netFromHash, netShareUrl, libraryTrackers, shareTrackers, KNOWN_TRACKERS } from './codec.js'
import { kindOf, extOf } from './infer.js'
import { readTags, thumbnail, readRange, fileReader, ShortRead } from './tags.js'
import { LIMITS, PeekLimit, meter, metered, imageType, needsPeek, wantsPeek, planTorrent, learnedFrom, createPeekQueue, holdReason, deferred, takesCover, sidecarCover, sidecarFills } from './peek.js'
import { checkSnapshot, blocked as dlBlocked, heldFor, panelModel, actionOf, ONLY_SHARERS } from './downloads.js'
import { tileShape, gridShape, shapeClass, fmtLength, madeCover, wantsMadeCover, stripStart, stripKey, stripSel, stripMove, stripTarget, userMoved, isolate } from './format.js'
import { $, h, icon, fmtBytes, fmtSpeed, fmtTime, fmtDuration, fmtRemaining, plural, tileTone, toast, say, modal, trapFocus, scrollEdges, revealBy, sidewaysWheel, stepLine } from './ui.js'
import { lookedPicture, build as buildCatalog, find, findIn, defaultRef, fileOrder, deckPicture, dockPicture, UNKNOWN_SHOW } from './catalog.js'
import { onDeck, listening, recentlyAdded, recentlyPlayed, sortItems, filterItems, neighbors, versionFor, deviceShelf, songsOf, songsAround, picksOf, picksThatCount } from './shelves.js'
import * as PO from './playorder.js'
import { W as RANK_W, nameFit, nearest } from './rank.js'
import { askOf, gather, libraryOnly, libraryWork, ranked, rowWork, stand } from './works.js'
import { addWord, barred, createFind, findView, linkOnly, nextSweep, askAgain as askAfresh, emptyWords, nextChange, sayings, sourceState, statusLine, troubles, stepTo, stillAsking, wantsDetails, FIND_MS, LAYER_TEXT, MIN_LETTERS } from './searchlayer.js'
import { outgoing, readTyped } from './filters.js'
import { rowMenu, actAfter } from './rowmenu.js'
import { NOW_KEY, createKeeper, hearAgain, without } from './comeback.js'
import * as DO from './docksong.js'
import { createLayers } from './layers.js'
import { createAhead, createDecks, deviceOf, mayLoad, volumeWords } from './decks.js'
import { FADES, fadeOf, fadePref, fadeWords } from './fades.js'
import { createFader, fadeDock } from './fader.js'
import { fullPlan, samePicture, wantsFull, ALIKE, RETRY } from './fullcover.js'
import { COVER, VISUALS, artSize, createGivenUp, createStage, givenUpLine, pictureOf, pictureWords } from './visuals.js'
import { sceneDraw } from './visual-scene.js'
import { canCapture, createTap } from './soundtap.js'
import { paletteOf } from './palette.js'
import { playingModel, sourceWords, playingLayout, stagePlan, dockCover, restAt, onInput, onlyWakes, padOnlyWakes, songMark } from './playing.js'
import { reach, enqueue, unclear, backWords, goneWords, lostWords, once, focusAfter as queueFocus } from './queue.js'
import { bookRefs, bookShelves, timeline, placeAt, bookTime, chapterTail, lengthOff, markAt, markLeft, nextInSeries, sameAuthorBooks, needLook, UNKNOWN_AUTHOR } from './books.js'
import { rewindFor, backFrom, resumePlace, newerPlace, lastHeard, createSleep, createWayBack, sleepText, leftText, SLEEP_CHOICES } from './listening.js'
import { createBookInfo, httpGet, recordPick, INFO_TEXT, STORE as BOOK_STORE } from './bookinfo.js'
import { createMediaInfo, aboutItem, lookedPictures, lookupLists, posterBackground, posterUrl, shownInfo, candPicture, MEDIA_TEXT, MEDIA_LIMITS, STORE as MEDIA_STORE } from './mediainfo.js'
import { pickerQuery, cleanQuery, pickerModel, pickerGate, pickToast, PICK_TEXT } from './matchpick.js'
import { subtitlesFor, hintsUndecodableAudio } from './naming.js'
import { BUILDS, currentPlatform, detectPlatform, downloadUrl, guideFor, SOURCE } from './platform.js'
import { bridgeNotice, NOTICE_TEXT, recheckMessage, PREF } from './onboard.js'
import { frontModel, appFrontModel, pluginIn, FRONT_TEXT, FRONT_COLS, BOX_ONLY } from './front.js'
import { summary as bridgeSummary, noSettings, cacheMeter, settingsModel, parseField, restartPlan, newerRelease, fieldTab, overLan, installLine, updateModel, updatePress, updateConfirm, quitPlan, ownedByApp, stillQuit, meetNote, motesAvailable, doorModel, pairingPlan, pairingFailed, DOOR_LABEL, CLOSE_OUT } from './bridgeinfo.js'
import { newClientId, leaseFor, dockFile, pausedFor, playerState, toldOf, createLeaseSender, streamingIncomplete, songNear } from './viewing.js'
import { pipeline, torrentLine, dockState, LABEL, AUDIO_AHEAD, startAt, rateChoices, BOOK_RATES, mediaFailed, playError, mediaFacts, peersOf, moteWatch, motePollDue } from './stages.js'
import { moteMark, markFacts, markHold, overDue } from './motemark.js'
import { newSwarm, step as swarmStep, draw as drawSwarm, swarmSize, swarmShown, sampleOf, motesNow, swarmHold, countHold, follow as swarmFollow, fromWires, wireIds, SHOW_AFTER, GAP_MS, FRAME_MS } from './swarm.js'
import { peersIcon, iconName, panelWords, panelPlace, pictureSide } from './peersicon.js'
import { sourceOf, networksOf, netNeeds, bringBack, openedOr, chosenFile, unrecorded, keepItem, NET_TEXT } from './netitem.js'
import { SHARING_TEXT, namesOf, nameCalls, shareList, pressOf, callsFor, backTries, sharers, headOf, placesOf, shareError, whyLine, tookOf, vouchOf, vouchCalls } from './sharing.js'
import { NETSET_TEXT, readNets, readSeen, netsOf, netRow, netMarkOf, firstDue, signInModel, stoppedWords, sumWords, beginWith, olderOf, loginBody, outcomeOf, netError, accountModel, forgetModel } from './netsettings.js'
import { driversOf, statesOf, lastOf, leftWith, leftAt, isNamed, storedNow, namedElsewhere, endLeft, tellSearch, quoted, tooOldForNets, NETS_OLD, NETWORK_TEXT, USE_TEXT } from './networks.js'
import { createPluginNetworks, createTyped, createArm } from './plugin-networks.js'
import { markDraw, marking, factsNamed, hashesOf, markNode } from './marks.js'
import { createNetCard, noLinkWords, LINK_TEXT as NL_TEXT } from './netlink.js'
import { netCardView, wayLine } from './netlink-view.js'
import { createNetSearch, FIND_TEXT } from './netsearch.js'
import { netViews, refocus } from './netsearch-view.js'
import { createNetPerson, createNetWriters } from './netperson.js'
import { netPersonView, netWritersView } from './netperson-view.js'
import { newNet, geometry, resize as resizeNet, begin as beginNet, answer as answerNet, fetched as fetchedNet, outRead, setState as setNet, moving as netMoving, draw as drawNet, fetchesOf, checkUploads, uploadsDue, loaderWords, FRAME_MS as NET_FRAME_MS } from './netpicture.js'
import { netBand, fillAround } from './netpicture-view.js'
import { netWait, holdOver, PROBE_MS } from './netwait.js'
import { createPluginProxy, PROXY_TEXT } from './plugin-proxy.js'
import { whenReady, createConnector, reopenWhy, letGo as mayLetGo } from './handles.js'
import { refusedWords } from './oldbridge.js'
import { DOOR_TEXT, mayAsk, offersDoor, readPermission, pressDoor, awaitNew, afterPress, mayRestore, tokenSum, proofStore, fitsProof, strayTab, overPart, noticeStands, DOOR_NOTE, noteStore, noticeNews, doorPart, noticeDue, inSight, watchNotice, turnOn } from './door.js'
import { linkKeeper, samePairing, linkQuestion, LINK_TEXT } from './pairlink.js'
import { soon, whenFree, mayLook, underWay, createLooker, handOvers, lookWords, TOUCH_MS, LOOK_MS, LOOK_TEXT } from './bridge-wait.js'
import { createStreamGuard, createSoundWatch, exactReader, hasMetadata, headerVerdict, soundVerdict } from './audioguard.js'
import { readAsf, asfSlicer } from './asf.js'
import { convertFirst, sourceKind, standIn, STAND_IN, dockPlaying, usableLength, convertOnError, startNow, sliceUsable, tempName, tempLock, isTemp } from './dockaudio.js'
import { KEY as PAIRING_KEY, library as bridgeLibrary, onLibrary, marks as bridgeMarks, onConnected } from './bridge.js'
import { watchTeller } from './watchtell.js'
import { openAtStart } from './idb.js'
import { createKeptBooks, KEPT_ROOM, KEPT_TEXT } from './keptbooks.js'
import { createMarkStore, createTexts, withMarks, DETAILS, TIMINGS, LOOKED } from './markstore.js'
import { timingOf } from './timingfit.js'
import { setFinished, sharePlace } from './bookmarks.js'
import { langCode, mayBeOne, readState as readingOf, mayFile, readsInRow } from './texts.js'
import { compare, listenAt } from './bookspan.js'
import { createPairs, heardTo, recordingKey } from './pairkeep.js'
import { createHeardBack } from './heardback.js'
import { askKids, checkKids } from './pairview.js'
import { PAIR_TEXT, furtherWords, mayShow, standLine } from './pairwords.js'
import { BOOK_TEXT, canRead, fileLine, finishWork, sameMark, farShare, formWords, langLine, listenRow, mayBeLine, otherRow as otherWords, pairWords, readDetails, readRow, sizesLine, unshownLine, wholeLine } from './booklines.js'
import { createSign, readLine, START_TEXT as READ_TEXT } from './bookstart.js'
import { handedText, handedTorrent } from './handed.js'
import { HOST, HOST_TEXT, channelFor, createSaver, createNow, createTaker, saveFailed, backStep, watchUpdate, updateState, updateRow as appUpdateRow, AUTO_LABEL } from './host.js'
import { MANIFEST } from './db.js'
import { PLAYLIST_LIMITS, PLAYLIST_TEXT } from './playlists.js'
import { rowsOf, rowNote, plays, listLine, mosaic, letterOf, waitingLine, pushedLine, gripKey, songsOfRows, keepPlace, standAt, idsAfter, spareNo, everyEntry } from './listview.js'
import { songsOfItem, songOfTrack, chooserRows, newWhy, newOnes, askAgain as askTwice, addedWords, addedRefs, farLine, sameSongs } from './adding.js'
import { createSync, syncLine, arrivedText } from './sync.js'
import { group as groupHits, whyText, HINT, rowsFor, createIndex, usesHealth } from './search.js'
import { ALL, HERE, merge as mergeSources, listsSig, sourceList, findRemote, whoLists, normalFilter, itemOrigin, badgeOf, canAct, sameRemote, addedMs, mergeHits, ownShow } from './sources.js'
import { isEmpty as emptyQuery, parse as parseQuery } from './query.js'
import {
  ACTION, completeHere, fileState, fileWords, keptPlace, fileActions, rowKey, controlsFor, CONTROLS_TEXT, torrentSummary, torrentActions, MARK_LABEL, haveSpans,
  servingLine, forgetPlan, overview, adoptEntry, mergeState, bridgeError, NO_DETAILS, storageNote, pct, cacheUsage, trackersToRestore, restoreSupported, restoreCheckDue
} from './cache.js'
import { targetsOf, torrentRefs, wholeRef, drawnOr, holdOf, stopPlan, askedMode, want, nextPut, settle, createAskQueue, createGrowth, setState, fits as fitsDisk, roomOf, focusAfter, lineWords, rowWord, pressWords, finishWords, fetchingWord, afterTimeout, failWords, LATE, cornerWords, headWords, choices, HOLD, longPress, menuPlace, isSheet, openLines, SETTLE, covers } from './disk.js'
import {
  parseJoin, joinLink, linkBase, shareLink, joinTries, addrLines, vpnNote, vpnTick, joinAddrs, linkNote, cleanName, checkListing, entryOf, shelves as remoteShelves, statusOf, vpnNear, STATE_DOT,
  TEXT as BTEXT, stateWords, joinError, joinOnPhone, joinDone, shareLine, shareState, shareChange, shareDone, shareDue, shareUnread, keepsWish, diskShareLine, linkLine, remoteLine, pollDue, MAX_NAME, lenderName, lenderOf, mergeListing
} from './remotes.js'
import {
  checkNearby, checkFound, checkOut, nearbyLine, nearbyRows, seenLine, emptyLine, pairLine, blockedLine, promptOf, pressOk, answerError, askError, searchDue, newest, answerBody, mergeHeard, typeDigits, outWords, TRIES, TEXT as NTEXT
} from './nearby.js'
import { checkBook, partsOf, askBodies, thereOf, toAsk, queuedOf, itemWords, askedWords, namedWords, thereError, sendAgain, askable, thereLines, thereLink, askNote, lookDue, isOpen, TEXT as THERE_TEXT } from './there.js'
import { checkSync, linesOf, cannot as cannotStep, switchError, checkSeen, removalNews, linked, SEEN_KEY, TEXT as STEP_TEXT } from './instep.js'
import { countsOf, checkWants, nameWords, wantWords, goesWith, whenLine, noticeOf, questionOf, wayOf, introOf, pairFetchRow, forWhom, changeError, mayError, askedFiles, rowsMoved, TEXT as WANT_TEXT } from './wants.js'
import { codeSteps, howSteps, playsOf, isPlayKey, madeNow, leftWords, playRow, pairsDue, usedCodes, sinceRead, revokeWords, revokeError, newPairNotice, backLine, codeError, consentLines, sameWords, listerOf, whyNot, againOf, TEXT as LTEXT } from './playlink.js'
import { encode as encodeQr, svgPath } from './qr.js'
import { hintFrom, meetWord } from './pad-meet.js'
import { linkIn, addressLink, BAD_LINK } from './motelink.js'
import { answer as connectAnswer, canBoth, comesBack, connectLink, askNow, givesOf, halfFor, isPin, returning, linkOf, moteAsk, motesHere, openPlan, remoteAsk, takesOf, turnsOn, undo as undoConnect, untouched, RETURN_MS, seekOther, TEXT as CTEXT } from './connect.js'
import { checkHost, newHost, newPad, addPad, dropPad, sweepPads, seenPad, renamePad, pairLink, remoteBase, roomHash, CLAIM_MS, MAX_PADS, MAX_NAME as PAD_MAX_NAME, checkPhone, readPhone, forgetTv, parsePair } from './pad-pair.js'
import { overPage, layerExit, putAddress, controlled, controlMark, rowFocus, remoteAble } from './pad-mount.js'
import { createPadHost } from './pad-host.js'
import { padAction, padMayPress, padPastLayer, padMayType, padMaySubmit, padBack, padNope, movedFocus, mayTell, navDepth, stampNav, fieldKind, nextVolume, seekTarget, playState, stateChanged, padLine, hostTrouble, troubleNext, ageing, PAD_TEXT, REFUSED_VIEWS, FOCUS_IDLE_MS, NOPE_EDGE, padGo, stripOf, layerOf, phoneRates, rateOffered, subsOf, subModes, artId, controlLine } from './pad-tv.js'
import { PAD_SELECT, PAD_GROUPS, PAD_RINGS, LIFT, classify as padClassify, enterOf, itemKey, routeMemory, afterDraw as padAfterDrawRule, landing as padLanding } from './pad-focus.js'
import { stateMessage, artOk, artParts } from './pad-wire.js'
import { move as padSpatialMove, start as padSpatialStart, edge as padEdge, ringBox } from './spatial.js'
import {
  movieLine, movieTileLine, versionLine, episodeCode, episodeTitle, seasonLabel, showLine, showTileLine, defaultSeason, deckLine,
  albumLine, trackArtist, subLabel, listState, EXTRA_LABEL, SORT_LABEL, TAB_LABEL,
  bookLine, bookTileLine, seriesLine, heardLine, recordingLine, playingLine, unsureWords,
  watchedLine, watchedShare, resumeLine, discLabel, albumVersionLine, tileYear, missingHeading, lineItem
} from './labels.js'
import { lookupModel, missingLine, missingTab, lookAllLabel, stateWords as infoWords, againToast, bookSummary } from './infosource.js'
import { FIRST as USE_FIRST, LINE_PREF, PREF as USES_PREF, TEXT as UTEXT, awayGuide, devices, firstRows, greet, press, readAll, readWishes, pick as pickUse, removal, send as sendUses, sharedRead, startPlan, tabModel, tickedOf, writeWishes } from './uses.js'
import { readSettings, packSettings, SETTINGS_TEXT, FOOTS, hasOwnLayout, keepOwnLayout } from './readset.js'
import { pivotRow, SETTINGS_TABS, subnavFor, appsModel, appsLanding, scopeModel, scopeApplies, scopeNotice, missingModel, placeRows, rovingIndex, NAV_TEXT } from './nav.js'
import { needLook as needLookMedia, lookLine, asIs, asBook, albumFields, trackOverride } from './review.js'
import { upNext, upNextLine, playsAlone, startCountdown, cancelCountdown, countdown, resumeAt } from './watching.js'
import { headerModel, bridgeMark, NARROW } from './topbar.js'
import { parseRoute, pivotOf, href, launchHash, canonicalHash, docsHref } from './routes.js'
import { installOffer, updateNotice, controllerChanged, launchEntry, warmUrls, workerSupported, INSTALL_TEXT } from './pwa.js'
import { keyAction, closes, isTypingTarget, SEEK_STEP, theaterTakesFocus, afterTheaterFocus, afterAskFocus, rowToRefocus, menuOwnsKeys, menuClosesOnFocusOut, backdropSlip } from './keys.js'
import { plugins as bridgePlugins } from './bridge.js'
import { createPluginStore } from './plugin-store.js'
import { createPluginHost } from './plugin-host.js'
import { createSandbox } from './plugin-sandbox.js'
import { buildApi, createActivation, createReturned, noteResults, noteView } from './plugin-api.js'
import { fromZip, workerSource, assetUrl } from './plugin-package.js'
import { canonRepo, grantDiff, grantOf, compareVersions, hostAllowed, newNameProblems, settingsToTake, keysMissing, updatePlan, sameKeeper, secretKeys, NETWORKS_OFFERED } from './plugin-manifest.js'
import { contributions, claimOf, leaves, toClassify, memoMoved, subtitlePlugins } from './plugin-registry.js'
import { check as checkView, render as renderView, redraw } from './plugin-view.js'
import { readCapped, bridgeMessage, RETRY_429, directSender } from './plugin-net.js'
import { GATE_TEXT, heldNote, shownGate, closedNow, gateModel, holdPress, holdAfter, heldKey, secondClick, mustWait, choiceOf, markOf, offWords, askBody, gateDone, doneBut, unreached, gateKey, stillSaid, whyWords, othersSee, sayNetworks } from './gate.js'
import { PROTECT_TEXT, choiceModel, notHere, atPress, waitingPress, choiceWaits, checkingWords, beingProved, reminderOf, remindWords, remindRow, shownLately, atMost, HINT_MS, WAIT_MS } from './protect.js'
import { shownPresets } from './proxy-presets.js'
import { borrowed, BORROWED, parseRepo, pinnedRepo, readPinned, assemble, repoStatus, refreshRepo, SUGGESTED as SUGGESTED_REPO } from './plugin-repo.js'
import { runSync, mirrorInstall, uploadPackage, afterKeep, mirrorRemoval, serial, OFFER_TEXT, diskSyncDue } from './plugin-disksync.js'
import { parseSubtitles, toVtt, createTracks, createModes, FILE_SUB_LIMITS } from './subtitles.js'
import { hintNow, hintsEmpty, pluginHints, hintRow, hintsSig, hintLine, hintWords, hintsSteps, claimedRepo, HINT_TEXT, CLAIM_TEXT } from './plugin-hints.js'
import { playerActions, itemActions, panelArgs, readImage, pictureAnswer, settingInput, pictureStore, thumbPicture, consentModel, librarySource, rowModel, removeModel, searchResults, providerRound, doneWords, classifyPass, nextInTorrent, sizeWords, reduceLink, pluginTold, sourceLink, linkRules, carriesOwn, attributionOf, createSharing, IMAGE_LIMITS, IMAGE_FETCH, providerPageDone, providerPageFailed, PROVIDER_ROWS } from './plugin-page.js'
import { createDeclarative, supplied, suppliedLines } from './plugin-sources.js'
import { LIMITS as FILE_LIMITS, fileName as libFileName, fileKind, select as selectParts, pluginSection, choosePlugins, pack, packBackup, measure, unpack, countParts, errorText as fileErrorText } from './libfile.js'
import { marksSection } from './markview.js'
import { countMarks, stayWords } from './markwords.js'
import { clearMarks, goneBooks, goesWhole, leftOf, CLEAR_TEXT } from './markclear.js'
import { createDrafts, withDrafts, dropStored } from './markdraft.js'
import { marksText, marksFileName } from './marktext.js'
import { marksToFile, takeMarks } from './markfile.js'
import { twoPlaces } from './otherplace.js'
import { plan as importPlan, batchOf, touchedHashes, undoOf, undoBatch, kindCounts, kindsLine, fits, previewModel, resultModel, undoneText, pluginRows, zipCheck, entryCheck, exportRows, exportShown, exportParts, exportTick, backupNotes, saveLabel, EXPORT_DEFAULTS, IO_TEXT } from './libplan.js'
import { suppliedOf } from './source-fields.js'
import { createHealthCache, createHealthQueue, createSightings, checkFacts, markView, lineView, whyView, wantsAsk, needOfEntry, needFor, isHash, checkable, badgesRow, holdsHealth, lineWanted, swapLine, takesHealth, checkedSecs, ageWords, sweepMarks, unscoredWords, waitBefore, markHash } from './health.js'

// remotes (pad-*.js): declared here, before the first view is drawn; the rest is near the end of the file
const PAD_STORE = 'mote:pads'
const PHONE_STORE = 'mote:pad' // the remote's own record: the Motes this device controls (remote/remote.js STORE)
const PAD_TRACKERS = KNOWN_TRACKERS.filter(t => t.startsWith('wss://'))
const MEET = { word: null, none: 0, busy: false } // meetHint's memory, and when a bridge last had no meeting point
const HANDED = { dlg: null, next: null } // what another app sent (askHanded): the question on the screen, and what waits for another dialog
const PAD = { rec: null, host: null, release: null, acks: new Map(), last: new Map(), beat: 0, sendT: 0, waitClose: null, reach: null, trouble: null, says: new Set(), focusAt: 0, mem: routeMemory(40), land: '', drawT: 0, art: new Map(), pic: { url: null, id: '' }, byRemote: false }
// the remote mode's ring (padRing): the box, what watches its target's size, and the target it is on
const padRingEl = h('div', { id: 'padring', 'aria-hidden': 'true', hidden: true })
const padRingSeen = new ResizeObserver(() => padRing())
let padRingOn = null
// The press as the page performs it; false when there was nothing to do or it is refused here.
const PAD_ACTIONS = {
  // what the phone wants, not "the other way round": one that comes late or twice changes nothing
  'music-shuffle': on => { if (on !== modes().shuffle) KEY_ACTIONS['music-shuffle'](); return true },
  'music-repeat': r => { if (r !== modes().repeat) { putRepeat(r); toast('Repeat ' + r) } return true },
  click: () => padPress(),
  back: () => {
    if (FL.find.open) { closeFind(); padDrawn(); return true }
    const to = padBack({ depth: NAV.depth, view: pageRoute().view })
    if (to === 'back') history.back()
    return to === 'home' ? PAD_ACTIONS.home() : to === 'back'
  },
  blur: () => { document.activeElement?.blur(); return true },
  'theater-seek': () => { theater.focus({ preventScroll: true }); padRing(); return true },
  home: () => {
    if (!$('#modal').hidden) $('#modal').click()
    if (!theater.hidden) closeTheater(false)
    closeFind({ left: true })
    document.body.classList.add('pad')
    if (location.hash === '#/' || location.hash === '') padStart(padItems(), true)
    // home's start target once it is drawn (padAfterDraw), even when a pivot or the search box kept focus
    else { PAD.land = 'home'; location.hash = '#/' }
    return true
  },
  submit: () => {
    const el = document.activeElement
    const f = padField(el); const search = el === qInput
    if (!padMaySubmit({ view: viewNow(), padNo: f.padNo, kind: fieldKind(f), value: el?.value ?? el?.textContent ?? '', search })) return false
    // the search box only searches: its own Enter opens a magnet or an info-hash, which a remote may not;
    // focus goes to the first result once they are drawn (padAfterDraw)
    if (search) { document.body.classList.add('pad'); searchNow(el.value.trim()); PAD.land = 'search'; padDrawn(); return true }
    if (el.form) el.form.requestSubmit?.()
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    return true
  },
  'dock-toggle': () => { if (SB && onItsWay() && !S.opening.held) return false; toggleDock(); return true },
  'dock-back': () => { skipBook(-SEEK_STEP); return true },
  'dock-ahead': () => { skipBook(SEEK_STEP); return true },
  'dock-prev': () => { stepAudio(-1); return true },
  'dock-next': () => { stepAudio(1); return true },
  fill: () => { theater.classList.toggle('fill'); return true },
  // the up-next card: ok plays the next one, back puts the card away (its own cancel / close)
  'offer-play': () => { const b = tv?.upCard?.querySelector('[data-k="upnext-play"]'); b?.click(); return !!b },
  'offer-close': () => { const b = tv?.upCard?.querySelector('.un-stop'); b?.click(); return !!b },
  'vol-up': () => padVolume('vol-up'),
  'vol-down': () => padVolume('vol-down'),
  mute: () => { const m = padSound(); if (!m) return false; m.muted = !m.muted; return true }
}
// Up here because a page opened at the remotes pane draws it at boot (padSay, near the end of the file).
// Only the time in it moves, once a minute: written in place, so a link in it keeps the focus, and not read
// out again. Past its 10 minutes it goes.
const padAge = ageing({
  next: () => troubleNext({ reach: PAD.reach, trouble: PAD.trouble, now: Date.now() }),
  draw: () => {
    const t = hostTrouble({ reach: PAD.reach, trouble: PAD.trouble, now: Date.now() })
    if (!t) return padSays()
    let shown = false
    for (const el of PAD.says) {
      if (!el.isConnected) { PAD.says.delete(el); continue }
      el.setAttribute('aria-live', 'off'); el.querySelector('p').firstChild.data = t.text; shown = true
    }
    return shown
  }
})
const NAV = { depth: 0, seen: false, fresh: false } // this history entry's depth among Mote's own (navStamp, at boot); fresh: it is a new one

// This device as another Mote's remote: remote/remote.js, drawn in a layer over the page at #/remote (openRemote,
// near the end). Its address is not the page's: whatever asks which page this is asks pageRoute().
const RM = { at: overPage(hash => parseRoute(hash).view === 'remote'), mounted: null, opener: null, fresh: false, turn: 0, css: null, watch: null, want: {}, now: {}, list: null, form: null }
const rlayer = $('#remote-layer')
const REMOTE_FULL = matchMedia('(max-width: 640px), (max-height: 560px)') // it covers the page (style.css .rlayer)
const REMOTE_LOW = matchMedia('(max-height: 560px)') // and the dock
// A book open to be read: reader.js, drawn in a layer at #/read/<hash>/<index> (openReader, near the remote's). The same
// holds for it: the page under it is the one that is asked about.
const RD = { at: overPage(hash => parseRoute(hash).view === 'read'), key: null, hash: null, mounted: null, opener: null, fresh: false, turn: 0, title: '', sign: createSign(safeSession()), broke: null, fetching: null, rev: 0 }
RD.broke = RD.sign.found()
const readerLayer = $('#reader')
function safeSession () { try { return window.sessionStorage } catch { return null } }
const pageHash = () => RD.at.under(RM.at.under(location.hash))
// Puts hash in the address in place of the one there; closes the remote if it was opened meanwhile.
const putPage = hash => { putAddress(RM.at, hash, shutRemote); if (RD.at.visit(hash).layer === 'close') shutReader() }
const pageRoute = () => parseRoute(pageHash())

// An app launch (share target, or a protocol handler forced into the query) carries its data in
// the query string. Move it into the fragment before anything else runs, so it never lingers in the
// URL, history or a later request (rule 7). bootUrl is kept for launchQueue (see launchEntry).
const bootUrl = location.href
let held = null // a Mote link with a key (motelink.js), taken out of the address at once; route opens its dialog
function holdLink (from = null) {
  const at = addressLink(location.hash)
  if (!at) return
  held = at.link
  // a bridge's link is no page: the one it was opened over stays
  history.replaceState(history.state, '', location.pathname + location.search + ((from && at.link.kind === 'bridge' && new URL(from).hash) || at.hash))
}
addEventListener('hashchange', e => holdLink(e.oldURL)) // before everything else that hears it
{
  const moved = launchHash(location.search)
  if (moved) history.replaceState(history.state, '', location.pathname + moved.search + (moved.hash || location.hash))
  holdLink()
}

const DEMO = 'magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel&tr=wss%3A%2F%2Ftracker.btorrent.xyz&tr=wss%3A%2F%2Ftracker.openwebtorrent.com&ws=https%3A%2F%2Fwebtorrent.io%2Ftorrents%2F&xs=https%3A%2F%2Fwebtorrent.io%2Ftorrents%2Fsintel.torrent'

const S = {
  live: new Map(), // infohash -> WebTorrent torrent
  connecting: new Map(),
  cur: null, // infohash currently shown
  play: null, // { hash, idx } audio in the dock
  order: null, // the order of the song in the element (playorder.js), null for anything else
  queue: [], // the songs to play before the order goes on (playorder.js); it stays when another song is pressed
  kept: null, // { order }: the song that came back after a reload, shown paused; nothing is fetched before play
  next: [], // [{ h, i }] what pressing play on the open title's page would read (the viewing lease's next)
  opening: null, // { hash, idx, at, order }: audio asked for and not yet in the element; the dock says what it waits for
  broke: null, // "hash:idx" of the file that could not be opened or played last, until another is asked for
  video: null, // { hash, idx } video in the theater
  dl: new Map(), // "hash:idx" -> { written, total, abort }
  start: new Map(), // "hash:idx" -> seconds (from share links)
  saving: new Map(), // infohash -> downloads pressed there and not over, from the press on
  exact: new Map(), // "hash:idx" -> seconds a plugin or a book's timeline asked to start at (applied as given, stages.js startAt)
  hold: new Set(), // "hash:idx" opened by moving through a paused book: loaded there, not started
  rate: new Map(), // "hash:idx" -> a playback speed a plugin asked for with that file
  going: null, // "hash:idx" of the file a book is on its way to
  over: null, // { b, next }: the book just finished and the one its series goes on with, shown in the dock
  wayBack: null, // { id, time }: a way back to offer once that book plays
  autoplay: null, // { hash, idx|null } pending from a share link
  from: null, // the catalog screen a video was started from; closing the theater returns there
  fromKey: null // and the control that started it, to focus again
}
const V = { hash: null, rows: new Map() } // refs into the rendered torrent view
const view = $('#view')
const key = (hash, idx) => hash + ':' + idx
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
const cmpFiles = (a, b) => fileOrder({ m: a.m, f: a }, { m: b.m, f: b })
const fsa = 'showSaveFilePicker' in window
const saveLine = channelFor(window, 'save')
const saver = saveLine && createSaver(saveLine) // inside the Android app

/* ------------------------------------------------------------------ torrents */

function attach (t) {
  const hash = t.infoHash
  if (S.live.get(hash) === t) return
  S.live.set(hash, t)
  t.on('error', e => {
    t.__failed = !t.ready // it never got its file details: fileDetails() makes a new one when asked again
    // keep or warm asked for them: that says so itself, in its own words
    // and the next song's was opened early: its own turn says so
    if (t.__failed && early === hash && !inUse(hash)) return
    if (!(t.__failed && DISK.asks.running(hash) && !S.saving.has(hash))) toast(gateClosed()?.text ?? 'Torrent error: ' + bridgeMessage(e.message || e), 'bad')
  })
  t.on('close', () => { if (S.live.get(hash) === t) S.live.delete(hash) })
  t.__t0 = Date.now()
  whenReady(t).then(onReady).catch(() => {})
}

// An item that is no torrent (netitem.js), by the library or by the bridge: nothing may ask for its id as if it were an info-hash.
const netOf = hash => lib.netOf(hash) || cacheTorrent(hash)?.net || null
const NW = { list: undefined, asking: null } // the networks this connection's bridge speaks, asked where an item first needs it
function askNetworks () {
  if (engine.mode !== 'bridge' || NW.list !== undefined || NW.asking) return
  const mine = NW.asking = engine.bridgeInfo().catch(() => null).then(info => {
    if (NW.asking !== mine) return // the answer of the bridge before
    NW.asking = null
    if (info) { NW.list = networksOf(info); paintNets() }
  })
}
/** The bridge has it in its own index: it plays, is kept and saved from there, like a torrent's file. */
const heldNet = hash => { const t = engine.mode === 'bridge' && cacheTorrent(hash); return !!t?.net && t.net === netOf(hash) }
// files of such items that the user started here himself: with one of Mote's own play buttons or links, or in its sheet
const startedNet = new Set()
const started = (hh, i) => { if (netOf(hh)) startedNet.add(key(hh, i)) }
/** May Mote read this file by itself? Any of a torrent; of an item from a network only one that is whole or that the user chose. */
const chosenNet = (hh, i) => !netOf(hh) || chosenFile(fileCache(hh, i), startedNet.has(key(hh, i)))
/** What the engine asks at every read of such an item. The file in the player was let in by openFile and may go on, also when its keeping is stopped. */
const mayRead = (hh, i) => chosenNet(hh, i) || [S.play, S.video].some(x => x?.hash === hh && x.idx === i)
// A link to a file is its play button. Pressed by hand or by a remote (padDo), never by a script, and not where a plugin draws the page.
let padPresses = false
addEventListener('click', e => {
  const a = (e.isTrusted || padPresses) && e.target.closest?.('a[href]')
  const r = a && pageRoute().view !== 'plugin' && parseRoute(a.getAttribute('href'))
  if ((r?.view === 'torrent' && r.idx != null) || r?.view === 'read') started(r.hash, r.idx)
}, true)
/** Why it cannot be fetched, null for a torrent and for what the bridge holds. */
function notFetched (hash) {
  const net = netOf(hash)
  if (!net || heldNet(hash)) return null
  askNetworks()
  return netNeeds(net, { bridge: engine.mode === 'bridge', networks: NW.list, app: !!HOST })
}
/** The library has not got it, and the bridge calls it no torrent: said, and nothing is added. A bare entry without its `nw` would be synced as a torrent. */
function refusedNew (hash) {
  const why = !lib.has(hash) && netOf(hash) && (notFetched(hash) || NET_TEXT.state)
  if (why) toast(why)
  return !!why
}
const paintNets = () => { for (const el of view.querySelectorAll('[data-net]')) setText(el, notFetched(el.dataset.net) || '') }
// held, as a bridge that holds back: said where it is pressed, never as an error of its own. The one way to a magnet of an item.
function magnetOf (hash) {
  const why = netOf(hash) && (notFetched(hash) || NET_TEXT.state)
  if (why) throw Object.assign(new Error(why), { held: true })
  const e = lib.get(hash)
  return sourceOf({ h: hash, n: e?.n, tr: e?.tr, told: e?.tp ? 'part' : TOLD.get(hash) }).magnet
}
// What the links opened in this visit said about their trackers (codec.js trackersTold). The bridge remembers it; not told, it shares nothing.
// 'part' stays with the item (`tp`): the page may be loaded again before the bridge gets it.
const TOLD = new Map()
const noteTold = (hash, told) => {
  if (told && TOLD.get(hash) !== 'part') TOLD.set(hash, told)
  if (told === 'part' && lib.has(hash) && !netOf(hash) && !lib.get(hash).tp) lib.upsert(hash, { tp: 1 })
}

// bg: the background peek queue (the bridge then makes it wait while a stream plays). handles.js decides
// who gets which object: a background add the user now wants becomes theirs (a stream elsewhere no longer
// defers it, and the background queue no longer lets it go: gc does), and nobody is handed one that was
// let go of or deferred.
const connectTorrent = createConnector({
  live: S.live,
  connecting: S.connecting,
  find: hash => engine.find(hash),
  add: (hash, bg) => heldNet(hash) ? engine.holdItem(cacheTorrent(hash), i => mayRead(hash, i)) : engine.add(magnetOf(hash), { bg }),
  attach
})
const connect = async (hash, how) => { if (!heldNet(hash)) magnetOf(hash); return connectTorrent(hash, how) }

function onReady (t) {
  const hash = t.infoHash
  if (unrecorded(netOf(hash), lib.netOf(hash))) return
  const prev = lib.get(hash)
  const files = t.files.map((f, i) => {
    const old = prev?.files?.[i]
    const r = { p: f.path, l: f.length }
    if (old && old.p === f.path && old.l === f.length) { if (old.x) r.x = old.x; if (old.th) r.th = old.th } // keep what we already learned
    return r
  })
  // asked for by keep or warm, and removed from the library meanwhile (by another device too): it stays away
  const asked = t.__asked && !inUse(hash)
  if (asked && !prev) return
  lib.upsert(hash, { n: t.name, size: t.length, files, tr: libraryTrackers(prev?.tr, t.announce) })
  if (S.cur === hash) { renderTorrent(); maybeAutoplay(t) }
  if (!asked) peekTorrent(t) // else the background queue reads it, in its turn
}

function maybeAutoplay (t) {
  const a = S.autoplay
  if (!a || a.hash !== t.infoHash) return
  S.autoplay = null
  const idx = a.idx != null ? a.idx : defaultRef(lib.get(t.infoHash))
  if (idx == null) return
  if (!chosenNet(t.infoHash, idx)) return toast(NET_TEXT.press) // a link or a plugin's row asked for it
  if (kindOf(t.files[idx]?.path || '') === 'audio') openFile(t.infoHash, idx)
  else if (a.find && FL.back) { // from the search: closing the film leads there, and no page of the torrent lies between
    S.from = FL.back.hash; S.fromKey = null; S.fromFind = true
    putPage(href.torrent(t.infoHash, idx)); route()
  } else location.hash = `#/t/${t.infoHash}/${idx}`
}

// opened, playing or about to play, or being saved
const inUse = hash => peekBusy(hash) || S.opening?.hash === hash || tv?.hash === hash || reads(hash)
const reads = hash => RD.hash === hash || RD.fetching?.hash === hash // a book that is open, or on its way
// something reads through its object, which must then stay the one it is (the torrent's page takes another)
const inHand = hash => peeking.has(hash) || S.saving.has(hash) || reads(hash) || [S.play, S.video, S.opening, tv].some(x => x?.hash === hash)

// Free peers/sockets for torrents nobody is looking at or listening to: at each page, and those of an opening that was
// stopped or replaced at once (looking). handles.js letGo decides.
function gc (looking = false) {
  for (const [hash, t] of S.live) {
    const may = mayLetGo({
      open: S.cur === hash,
      playing: S.play?.hash === hash,
      video: S.video?.hash === hash,
      saving: S.saving.has(hash) || [...S.dl.keys()].some(k => k.startsWith(hash)),
      opening: S.opening?.hash === hash || reads(hash),
      waiting: peekWaiting.has(hash),
      peeking: peeking.has(hash),
      asked: DISK.asks.running(hash),
      next: decks.held?.h === hash || early === hash
    }, { ready: !!t.ready, looking })
    if (may === 'peeked') peekRelease.add(hash)
    if (may === 'go') { S.live.delete(hash); engine.destroy(t) }
  }
}

// Stop using a torrent in this page (player, dock, handle). Deletes nothing anywhere.
function release (hash) {
  dropAsk(hash)
  const t = S.live.get(hash)
  if (S.play?.hash === hash) stopAudio()
  if (S.video?.hash === hash) closeTheater(false)
  if (t) { S.live.delete(hash); engine.destroy(t) }
}

/* ------------------------------------------------- the bridge cache (warm, keep) */

// The bridge's /state: what is on disk. Read from the bridge every time, never stored by the page
// (the bridge is the source of truth; the library keeps names and metadata).
// changed: the torrents the page set a mode of since the answer under way was asked for
const C = { state: null, loading: null, sig: '', at: 0, rev: 0, changed: new Set(), reads: 0 }
const ANSWER_MS = 20000 // the bridge answers /state and a mode at once: after this something hangs, and the rest goes on
function refreshCache () {
  if (engine.mode !== 'bridge') { C.state = null; return Promise.resolve(null) }
  if (C.loading) return C.loading
  C.changed.clear()
  // an answer asked for before a mode was set would bring that torrent's old modes back for a moment (mergeState)
  C.loading = engine.cacheState(AbortSignal.timeout(ANSWER_MS)).then(st => { C.reads++; C.state = mergeState(st, C.state, C.changed); C.at = Date.now(); C.failed = false; return C.state }, () => { RT.ok = false; RT.asked = 0; return C.state }).finally(() => { C.loading = null })
  return C.loading
}
// The state as it is from now on (an answer under way was asked for before). -> whether the bridge gave it
async function readState () {
  await C.loading
  const n = C.reads
  await refreshCache()
  return C.reads !== n
}
// by hash, made once per answer (putTorrent counts C.rev up): a grid asks for every tile
const byHash = { st: null, rev: -1, map: new Map() }
function cacheTorrent (hash) {
  if (byHash.st !== C.state || byHash.rev !== C.rev) Object.assign(byHash, { st: C.state, rev: C.rev, map: new Map((C.state?.torrents || []).map(t => [t.infoHash, t])) })
  return byHash.map.get(hash) || null
}
// Trackers the library holds that the bridge lost (trackersToRestore): sent one at a time, a second
// apart, each torrent once a visit; only this library's own items, never a linked library's
const RT = { done: new Set(), busy: false, ok: false, asked: 0 }
async function restoreTrackers () {
  if (RT.busy || engine.mode !== 'bridge' || !C.state) return
  const todo = trackersToRestore(lib.all(), C.state.torrents, RT.done)
  if (!todo.length) return
  RT.busy = true
  try {
    // an older bridge would start each torrent: ask its version (restoreCheckDue), and again after
    // the connection was lost, since the bridge that answers next may be another version
    if (restoreCheckDue(RT, Date.now())) {
      RT.asked = Date.now()
      const info = await engine.bridgeInfo().catch(() => null)
      RT.ok = restoreSupported(info?.version); doorNews(info)
    }
    if (!RT.ok) return
    for (const { hash, magnet } of todo) {
      RT.done.add(hash)
      await engine.addTrackers(magnet)
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
  } finally { RT.busy = false }
}
// kept, warmed or fully cached on the bridge: the user (or a plugin they pressed) wanted it there. A
// partial file is not counted: reading a torrent's page for tags and pictures leaves those behind.
const onDiskByChoice = hash => !!cacheTorrent(hash)?.files?.some(f => ['kept', 'keeping', 'warming', 'cached'].includes(fileState(f).state))
const liveOf = hash => engine.mode === 'bridge' ? engine.liveStats(hash) : null
const moteGiving = moteWatch()
// your other Motes' part in a torrent, from the newest thing the bridge said (swarm.js motesNow)
const heldSwarm = swarmHold()
const swarmIn = hash => heldSwarm(hash, liveOf(hash), Date.now())
const motesIn = hash => engine.mode === 'bridge' ? motesNow(swarmIn(hash), cacheTorrent(hash)?.fromMotes) : null
// when it was read: the stream's is new with every message
const motesAt = motes => motes?.live ? Date.now() : C.at
const peersHeld = countHold()
// what a torrent's Motes are, for the downloads panel (downloads.js panelModel)
function motesOf (hash) {
  const fromMotes = motesIn(hash)
  return { fromMotes, giving: moteGiving(hash, fromMotes, Date.now(), motesAt(fromMotes)), name: lenderName(R.list, R.listings, hash) }
}
// A torrent's peers as the loader words them: strangers only, and the name of your other Mote giving it
// pieces now ('' when it cannot be told which), else mote null (stages.js peersOf and moteWatch, remotes.js lenderName)
function peersFor (hash, count) {
  const fromMotes = motesIn(hash)
  const p = peersOf(count, fromMotes, moteGiving(hash, fromMotes, Date.now(), motesAt(fromMotes)))
  const n = fromMotes?.peers ?? p.peers
  return { peers: engine.mode === 'bridge' ? peersHeld(hash, liveOf(hash), n) : n, mote: p.mote ? lenderName(R.list, R.listings, hash) : null }
}
// `/state` again every few seconds while a torrent in view may get pieces from a Mote, so moteWatch sees its count grow
const inViewSince = new Map() // hash -> when it came into view (ms)
function pollMotes () {
  const now = Date.now()
  const hashes = new Set(engine.mode === 'bridge' ? [S.cur, tv?.hash, S.play?.hash, RD.hash].filter(Boolean) : [])
  for (const hash of inViewSince.keys()) if (!hashes.has(hash)) inViewSince.delete(hash)
  for (const hash of hashes) if (!inViewSince.has(hash)) inViewSince.set(hash, now)
  if (!hashes.size || !C.state) return
  const inView = [...hashes].map(hash => ({ fromMotes: cacheTorrent(hash)?.fromMotes, live: liveOf(hash)?.state === 'live', since: inViewSince.get(hash) }))
  if (motePollDue(inView, C.at, now)) refreshCache()
}
const liveFor = hash => { const l = liveOf(hash); return l && { ...l, ...peersFor(hash, l.peers) } }
function fileCache (hash, idx) {
  const f = cacheTorrent(hash)?.files?.[idx]
  return f ? fileState(f, liveOf(hash)?.files?.[idx] ?? null) : null
}
const controls = () => controlsFor({ bridge: engine.mode === 'bridge', cache: C.state?.cache })
// A marker for a file that plays with no peers: 'kept' | 'cached' | null
function refMark (hash, idx) {
  const fs = fileCache(hash, idx)
  return fs?.state === 'kept' ? 'kept' : fs?.ready ? 'cached' : null
}
function putTorrent (t) {
  if (!C.state || !t?.infoHash) return
  C.changed.add(t.infoHash)
  const list = C.state.torrents || (C.state.torrents = [])
  const i = list.findIndex(x => x.infoHash === t.infoHash)
  if (i < 0) list.push(t); else list[i] = t
  C.rev++
}
// The bridge said it does not know this torrent: what an older answer listed is over.
function dropTorrent (hash) {
  if (!C.state?.torrents) return
  C.rev++
  C.changed.add(hash)
  C.state.torrents = C.state.torrents.filter(t => t.infoHash !== hash)
}
function afterCacheChange () {
  if (S.cur && V.hash === S.cur) { renderDiskBar(); updateLive() }
  if (tv) renderPlayerDisk(tv, true)
  if (pageRoute().view === 'disk') refreshSection(true)
  drawDisk()
}

/* ---- "fetching now" (bridge 0.6): what the bridge fetches, the user's pauses (js/downloads.js decides) ---- */
const DL = { snap: null, busy: new Set() }
engine.onDownloads(raw => {
  DL.snap = checkSnapshot(raw)
  if (pageRoute().view === 'bridge') drawNow()
  if (tv) renderPlayerDisk(tv)
  drawDisk()
  refeed()
})
const dlSnap = () => engine.mode === 'bridge' && engine.downloads() ? DL.snap : null
// this page's own player still missing data: background reading waits (page-only mode included)
const localStreaming = () => streamingIncomplete(viewingPlayers(), (h, i) => S.live.get(h)?.files?.[i]?.progress)
const backgroundHold = () => holdReason({ video: !!S.video, local: localStreaming(), bridge: dlBlocked(dlSnap()) })

async function holdAction (op, hash, idx) {
  const k = op + '|' + hash + '|' + (idx ?? '')
  if (DL.busy.has(k)) return
  DL.busy.add(k); drawNow()
  try {
    const call = op === 'pause' ? engine.pauseDownload : op === 'resume' ? engine.resumeDownload : null
    const r = call ? await call(hash, idx) : op === 'stop' ? await engine.stopAllDownloads() : await engine.resumeAllDownloads()
    DL.snap = checkSnapshot(r) || DL.snap
  } catch (e) { toast(bridgeError(e.status, e.message), 'bad') }
  DL.busy.delete(k)
  drawNow()
  await refreshCache()
  afterCacheChange()
}

// The panel has its own box, redrawn on every events message without touching the settings form;
// the focused button is found again by its action.
function drawNow () {
  const box = document.getElementById('bnow')
  if (!box) return
  const focused = box.contains(document.activeElement) ? document.activeElement.dataset.act : null
  box.replaceChildren(...nowPanel())
  if (focused) box.querySelector(`[data-act="${CSS.escape(focused)}"]`)?.focus()
}

function nowPanel () {
  const m = panelModel(DL.snap, { title: hash => lib.get(hash)?.n || null, motes: motesOf, closed: gateClosed(), asked: hh => forWhom(cacheTorrent(hh)?.asked), netName: id => marks().on ? '' : FIND.label(id), netRefused })
  const btn = (act, label, extra = '') => {
    const busy = DL.busy.has(act)
    return h('button', { class: 'btn sm sec ' + extra, type: 'button', data: { act }, disabled: busy || null, onclick: () => runAct(act) }, label)
  }
  const head = h('div', { class: 'nowhead' }, h('h2', { class: 'bh' }, 'fetching now'),
    m && h('span', { class: 'nowall' }, m.stopAll && btn('stop||', 'stop all'), m.resumeAll && btn('resumeall||', 'resume all')))
  if (!m) return [head, h('p', { class: 'small' }, engine.downloads() ? '' : 'This bridge does not list what it fetches. Bridge 0.6 does.'), gateLine()].filter(Boolean)
  if (m.empty) return [head, m.note && h('p', { class: 'small' }, m.note), h('p', { class: 'small' }, 'nothing is fetching.'), gateLine()].filter(Boolean)
  return [head, m.note && h('p', { class: 'small', role: 'status' }, m.note),
    h('div', { class: 'nowlist' }, ...m.groups.map(g => h('div', { class: 'nowgroup' },
      h('div', { class: 'nowrow' }, h('span', { class: 'nowname' }, g.name), g.action ? btn(g.action, g.label) : h('span', {})),
      h('p', { class: 'nowline small' }, nowSrc(g), g.line),
      ...g.files.map(f => h('div', { class: 'nowfile' },
        h('div', { class: 'nowrow' }, h('span', { class: 'nowname' }, f.name), f.action ? btn(f.action, f.label) : h('span', {})),
        h('p', { class: 'nowline small' }, [f.why, f.text].filter(Boolean).join(' · ')),
        f.only && h('p', { class: 'nowline small' }, ONLY_SHARERS.text, ' ', h('a', { class: 'link', href: href.list('music', { f: 'share' }) }, ONLY_SHARERS.link)),
        h('div', { class: 'meter nowmeter', role: 'presentation' }, h('i', { style: { width: (f.fraction * 100).toFixed(1) + '%' } })))),
      g.more && h('p', { class: 'small' }, g.more)))),
    m.more && h('p', { class: 'small' }, m.more), gateLine()].filter(Boolean)
}

// where a group of "fetching now" came from, before its line: the bridge's own word on the network, else what the library knows
function nowSrc (g) {
  const s = g.net ? marks().net(g.net) : null
  return s ? [markNode(h, svgNode, s), ' · '] : !g.net && srcOf([g.hash]) ? [srcOf([g.hash]), ' · '] : null
}
/** For a refused row of a network of persons where Mote makes the name (downloads.js). */
function netRefused (id) {
  const n = netList().find(x => x.id === id)
  return n?.facts?.makesName && n.facts.sources === 'persons' ? { sharers: n.facts.sharersFirst && !n.now?.shares } : null
}
function runAct (act) {
  if (act === 'stop||') return holdAction('stop')
  if (act === 'resumeall||') return holdAction('resumeall')
  const a = actionOf(act)
  if (a) holdAction(a.op, a.hash, a.idx)
}

async function setMode (hash, idx, mode) {
  try {
    putTorrent(await engine.setMode(hash, idx, mode))
  } catch (e) { toast(bridgeError(e.status, e.message), 'bad') }
  await C.loading // a poll that started before the change would bring back the old state: let it land, then ask again
  await refreshCache()
  afterCacheChange()
}

// Several files of one torrent, one request each (used when the whole-torrent form would touch kept files).
async function setModes (hash, idxs, mode) {
  try {
    for (const i of idxs) putTorrent(await engine.setMode(hash, i, mode))
  } catch (e) { toast(bridgeError(e.status, e.message), 'bad') }
  await C.loading // a poll that started before the change would bring back the old state: let it land, then ask again
  await refreshCache()
  afterCacheChange()
}

/* ---- keep and warm without playing: an item page's disk line (js/disk.js decides and words it) ---- */
// pending: what the user asked and the bridge has not answered, in memory only (disk.js want); line: the one line
// of the page on screen; rows: the words of the rows under it; asks: the torrents whose file details are asked for, two
// at a time; stops: what is said once the bridge has done it; presses: what failed of each, said once when it is over
const DISK = { pending: new Map(), asks: createAskQueue({ run: hash => fileDetails(hash) }), stops: [], presses: new Set(), n: 0, growth: createGrowth(), line: null, rows: [], sending: false, pressed: 0 }
const lengthAt = (hh, i) => (lib.get(hh) || merged().byHash?.get(hh))?.files?.[i]?.l || 0
const diskRefs = (item, kind, season = null) => targetsOf(item, kind, { season, length: lengthAt, held: (hh, i) => holdOf(fileCache(hh, i)) })
// the versions of the film or episode a file belongs to
const versionsOf = r => wholeCat().byRef.get(key(r.h, r.i))?.item?.versions
const diskSet = refs => {
  const now = Date.now()
  return setState(refs, { fileOf: fileCache, liveOf, dl: dlSnap(), stopped: !!gateClosed()?.known, pending: DISK.pending, since: hh => DISK.growth.since(hh, now), now })
}
// null while the bridge does not know the torrent's files
const fileStates = hash => { const t = cacheTorrent(hash); return t?.files?.length ? t.files.map((_, i) => fileCache(hash, i)) : null }

// The peers of a set as its words name them: strangers together, and a Mote that gives it pieces now.
function diskPeers (hashes) {
  const ls = hashes.map(liveFor).filter(Boolean)
  if (!ls.length) return null
  return { peers: ls.reduce((n, l) => n + l.peers, 0), mote: ls.find(l => l.mote != null)?.mote ?? null }
}

// The room for a set. What somebody reads now (the events stream says so) is not cleared from the cache.
const diskRoom = st => roomOf(C.state, { hashes: st.hashes, reading: hash => Object.values(liveOf(hash)?.serving || {}).some(s => s.readers > 0) })

/**
 * The line for one item, or null where there is nothing to say (no bridge, --no-cache). Before the bridge's state was
 * read it is drawn empty, so the page does not move when it arrives. again(): the item's files now.
 */
function diskLine (refs, { name, noun = '', version = '', again = null, parts = '', without = '' }) {
  DISK.line = null
  if (!refs?.length || !['controls', 'unknown'].includes(controls())) return null
  const el = h('div', { class: 'diskline' })
  DISK.line = { el, refs, name, noun, version, again, parts, without, id: refs.map(r => key(r.h, r.i)).join(), key: '' }
  drawDiskLine()
  return el
}
function drawDiskLine () {
  const L = DISK.line
  // which version stands for the film changes with what is kept (targetsOf)
  const refs = L.again?.()
  if (refs?.length) { L.refs = refs; L.id = refs.map(r => key(r.h, r.i)).join() }
  const on = controls() === 'controls'
  L.el.hidden = !on && controls() !== 'unknown'
  if (!on) return
  const st = diskSet(L.refs)
  for (const hh of st.hashes) DISK.growth.see(hh, liveOf(hh), Date.now())
  const remote = remoteOnly(L.refs)
  const elsewhere = remote ? 0 : new Set(L.refs.filter(r => !acts(r.h)).map(r => r.u)).size
  const w = lineWords(st, fitsDisk(st, diskRoom(st)), diskPeers(st.hashes), { noun: L.noun, version: L.version, parts: L.parts, without: L.without, origin: remote ? badgeFor({ refs: L.refs }) : '', elsewhere })
  // the finish is said once, to whoever is on the page; the player says its own
  if (DISK.was?.id === L.id && !tv) { const done = finishWords(DISK.was.state, st, L.name); if (done) say(done) }
  DISK.was = { id: L.id, state: st.state }
  const motes = st.state === 'kept' ? [] : motesFor(L.refs)
  const ask = st.state === 'fetching' ? null : thereLink(motes, partsNow(L.refs))
  if (ask) w.links = [...w.links, ask]
  fillDiskLine(L, w, (a, b) => a.id === 'onAny' ? openThere(b, L) : a.mote ? pressThere(a, L.refs, L.name) : pressDisk(a, L.refs, L.name), { files: href.torrent(L.refs[0].h), adds: remote || elsewhere > 0 })
  drawThereLine(L, motes, !!ask)
}
// Patched in place, so focus and the pointer stay on the same spot; the links are made again only when they change.
function fillDiskLine (L, w, press, { files = '', adds = false } = {}) {
  const k = w.links.map(a => a.id + (a.mote ? a.label : '')).join() + adds
  if (!L.words) {
    L.label = h('span', {}); L.words = h('span', { class: 'dd' }); L.bar = h('i')
    L.meter = h('div', { class: 'meter', role: 'presentation' }, L.bar)
    // the links have a place of their own: the words above change every second and must not push them about, and what
    // stops a fetch stands at the far end, never where the press that started it was
    L.acts = h('div', { class: 'dacts' })
    L.there = h('div', { class: 'there' })
    L.el.replaceChildren(L.label, L.words, L.meter, L.acts, L.there)
  }
  if (L.label.className !== 'cs ' + w.cls) L.label.className = 'cs ' + w.cls
  setText(L.label, w.label); setText(L.words, w.words)
  L.words.classList.toggle('warnw', w.warn)
  L.meter.classList.toggle('off', w.fraction == null)
  L.bar.style.width = ((w.fraction || 0) * 100).toFixed(1) + '%'
  if (k === L.key) return
  L.key = k
  const at = linkAt(L.acts)
  const links = w.links.map((a, n) => a.id === 'files'
    ? h('a', { class: 'link', href: files, data: { k: 'disk:' + n, pad: 'skip' } }, a.label)
    // another Mote's item: warm and keep add it to the library, which is the owner's own press (as addButton)
    : h('button', { class: 'link' + (a.mode === 'stream' ? ' stop' : a.mote ? ' named' : ''), type: 'button', title: ACTION[a.id]?.tip, data: { k: 'disk:' + n, ...(((adds && a.mode && a.mode !== 'stream') || a.mote || a.id === 'onAny') && { pad: 'no' }) }, 'aria-haspopup': a.id === 'onAny' ? 'menu' : null, onclick: ev => press(a, ev.currentTarget) }, a.label))
  L.acts.replaceChildren(...links)
  // no link left: focus waits on the line and goes back to a link when there is one, instead of falling to the page
  lineFocus(L, { at, onLine: document.activeElement === L.el })?.focus({ preventScroll: true })
}

// What of the line takes the focus (disk.js focusAfter), or null. While it waits on the line, the line has its link's
// data-k, so a page drawn anew finds the place again (byFocusKey).
function lineFocus (L, { at, onLine = false }) {
  const links = linksIn(L.acts)
  const { to, held } = focusAfter({ at, count: links.length, held: L.held, onLine })
  L.held = held
  if (held < 0) delete L.el.dataset.k; else { L.el.tabIndex = -1; L.el.dataset.k = 'disk:' + held }
  return to === 'line' ? L.el : to == null ? null : links[to]
}

/* ---- asking another Mote to download something there (js/there.js decides and words it) ---- */
// books: what each said last, by its id; at: when it was asked; seen: for which place (lookDue); busy: the
// item a press is about; queue: what that Mote did not take yet, { items: bodies, next }; line: one call after another. None of it is stored
const TH = { books: new Map(), at: new Map(), seen: new Map(), busy: new Map(), queue: new Map(), line: new Map(), n: 0, got: new Map(), moved: -Infinity } // moved: when a row of the list last did
const thereMotes = () => engine.mode === 'bridge' ? askable({ here: C.state?.remotes?.asks === true, remotes: R.list, listings: R.listings, status: R.status, books: TH.books }).map(m => ({ ...m, busy: TH.busy.has(m.id), queue: TH.queue.get(m.id)?.items || [] })) : []
const entryAt = hh => lib.get(hh) || merged().byHash?.get(hh)
// refs: as pressDisk's
const partsNow = refs => partsOf(refs, hh => { const e = entryAt(hh); return fileStates(hh)?.length || (e?.files && !e.partial && !e.cut ? e.files.length : 0) })
// a private torrent is not asked for: the bridge refuses it too
const motesFor = refs => [refs].flat().some(r => entryAt(r.h || r)?.facts?.state === 'private') ? [] : thereMotes()
const askNoteNow = motes => askNote(motes, { way: wayOf(gateHere()), closed: !!gateClosed()?.known })

// Every answer is the whole book. One that was asked for before the one in hand is late.
async function bookFrom (id, call) {
  const n = ++TH.n
  TH.at.set(id, Date.now())
  const b = checkBook(await call)
  if (n < (TH.got.get(id) || 0)) return
  TH.got.set(id, n)
  if (b) TH.books.set(id, b)
}
function thereFailed (id, e) {
  const l = R.listings.get(id)
  if (e.status === 403 && l) { R.listings.set(id, { ...l, fetch: false }); TH.books.delete(id) } // its next list says it anew
  if (e.status === 404) loadRemotes().then(drawThere) // taken away elsewhere
}
// Where what a Mote said stands now: its own page, an item's page, or the choice on a tile. refs: of that item
function therePlace (m) {
  const r = pageRoute()
  if (r.view === 'on' && r.id === m.id) return { place: 'on' }
  if (DK.menu) return { place: 'menu ' + DK.menu.e.id, refs: DK.menu.e.refs() || DK.menu.e.hash }
  return DISK.line?.el.isConnected ? { place: 'item ' + location.hash, refs: DISK.line.refs } : { place: '' }
}
setInterval(() => {
  sendOn()
  if (document.hidden) return
  const now = Date.now()
  for (const m of thereMotes()) {
    const { place, refs } = therePlace(m)
    if (!m.reach || !place) { TH.seen.delete(m.id); continue }
    const open = refs ? !!thereOf(m.book, partsNow(refs))?.open.length : !!m.book?.lines.some(isOpen)
    if (TH.busy.has(m.id) || !lookDue({ place, seen: TH.seen.get(m.id), open, since: now - (TH.at.get(m.id) || 0) })) continue
    TH.seen.set(m.id, place)
    bookFrom(m.id, engine.remotes.asked(m.id)).catch(e => thereFailed(m.id, e)).then(drawThere)
  }
}, 1000)
function drawThere () { drawDisk(); drawThereList() }

const inLine = (id, fn) => { const p = (TH.line.get(id) || Promise.resolve()).then(fn); TH.line.set(id, p.catch(() => {})); return p }
const same = (a, b) => a.hash === b.hash && String(a.files) === String(b.files)
// One request after another until all went, or that Mote takes no more now: it keeps its place, and sendOn goes on.
// Any other error is thrown. -> how many went
async function sendQueue (id, q) {
  let n = 0
  while (q.items.length) {
    const b = q.items[0]
    const drop = () => { q.items = q.items.filter(x => x !== b) }
    try { await inLine(id, () => q.items.includes(b) && bookFrom(id, engine.remotes.ask(id, b))); drop(); n++ } catch (e) {
      const ms = sendAgain(e)
      if (!ms || (!n && e.status !== 429)) { if (e.status === 409) drop(); else if (!ms) q.items = []; throw e } // a private one: the others still go
      q.next = Date.now() + ms
      break
    }
  }
  return n
}
// While the page is open, also in the background: nobody has to press again.
function sendOn () {
  for (const id of TH.queue.keys()) if (R.loaded && !R.list.some(x => x.id === id)) TH.queue.delete(id)
  for (const m of thereMotes()) {
    const q = TH.queue.get(m.id)
    if (!q?.items.length || !m.reach || m.busy || q.sending || Date.now() < q.next) continue
    q.sending = true
    sendQueue(m.id, q).catch(e => {
      if (sendAgain(e)) { q.next = Date.now() + sendAgain(e); return } // away for now
      thereFailed(m.id, e); toast(thereError(e, m.name), 'bad')
    }).then(() => { q.sending = false; drawThere() })
  }
}

// One press asks, or takes back: no question here. a: a line of thereLines
const partsKey = parts => parts.map(p => p.hash + (p.files || '')).join()
function pressThere (a, refs, name) {
  const now = Date.now(); const again = now - DISK.pressed < 400 // as pressDisk's
  DISK.pressed = now
  const m = thereMotes().find(x => x.id === a.mote)
  if (!m || again) return
  if (a.id.startsWith('see:')) { location.hash = href.on(m.id); return }
  const parts = partsNow(refs)
  if (!a.id.startsWith('back:')) return askThere(m, askBodies(toAsk(thereOf(m.book, parts), parts), name, nameOf, parts.length > 1), partsKey(parts))
  const q = TH.queue.get(m.id)
  if (q) { const gone = queuedOf(q.items, parts); q.items = q.items.filter(b => !gone.includes(b)) }
  // what was on its way is in the book by then
  return backThere(m, () => thereOf(TH.books.get(m.id), parts)?.open || [], partsKey(parts))
}
async function pressed (m, key, run) {
  if (TH.busy.has(m.id)) return
  TH.busy.set(m.id, key)
  drawThere()
  try { say(await run()) } catch (e) { thereFailed(m.id, e); toast(thereError(e, m.name), 'bad') }
  TH.busy.delete(m.id)
  drawThere()
}
const backThere = (m, rids, key = '') => pressed(m, key, () => inLine(m.id, async () => {
  for (const rid of rids()) await bookFrom(m.id, engine.remotes.takeBack(m.id, rid))
  return THERE_TEXT.back
}))
const askThere = (m, bodies, key = '') => pressed(m, key, async () => {
  const q = TH.queue.get(m.id) || { items: [], next: 0 }
  TH.queue.set(m.id, q)
  const mine = bodies.filter(b => !q.items.some(x => same(x, b)))
  q.items = [...mine, ...q.items]
  try { await sendQueue(m.id, q) } catch (e) { if (e.status !== 409) q.items = q.items.filter(x => !mine.includes(x)); throw e }
  const left = mine.filter(b => q.items.includes(b)).length
  return left ? THERE_TEXT.some(m.name, mine.length - left, mine.length) : THERE_TEXT.asked(m.name)
})
// Under an item's line: what came of asking for it, and what to know before the first press.
const DAY = 86400000
function drawThereLine (L, motes, offered) {
  const parts = partsNow(L.refs)
  const rows = motes.flatMap(m => {
    const asking = TH.busy.get(m.id) === partsKey(parts)
    const at = thereOf(m.book, parts)
    const w = asking ? { words: THERE_TEXT.asking(m.name), presses: [] } : at?.state === 'no' && Date.now() - at.at * 1000 > DAY && !queuedOf(m.queue, parts).length ? null : itemWords(m, parts)
    return w ? [{ m, ...w, words: namedWords(w.words, m.name, motes.length > 1) }] : []
  })
  const note = offered ? askNoteNow(motes) : ''
  // the words change every few seconds: the buttons stay, so a press on its way is not lost
  const sig = JSON.stringify([rows.map(r => [r.m.id, r.presses, r.see, r.m.busy]), note])
  if (sig === L.thereSig) return rows.forEach((r, n) => setText(L.there.children[n].firstChild, r.words))
  L.thereSig = sig
  const fk = L.there.contains(document.activeElement) ? document.activeElement.dataset.k : null
  L.there.replaceChildren(...rows.map(({ m, words, presses, see }) => h('p', {}, see ? h('a', { class: 'link', href: href.on(m.id), data: { k: 'see:' + m.id } }, words) : h('span', {}, words),
    presses.map(press => h('button', { class: 'link', type: 'button', disabled: m.busy, data: { k: (press === 'back' ? 'there:' : 'again:') + m.id, pad: 'no' }, 'aria-label': `${THERE_TEXT.press[press]}: ${L.name}`, onclick: () => pressThere({ id: (press === 'back' ? 'back:' : 'on:') + m.id, mote: m.id }, L.refs, L.name) }, THERE_TEXT.press[press])))),
  ...(note ? [h('p', { class: 'small' }, note)] : []))
  if (!fk) return
  // the button is gone when the download arrived: the focus stays on the line instead of falling to the page
  const to = L.there.querySelector(`[data-k="${CSS.escape(fk)}"]:not(:disabled)`)
  if (!to) L.el.tabIndex = -1
  ;(to || L.el).focus({ preventScroll: true })
}
// With more than one Mote the page's link opens them, in the menu of a row.
function openThere (btn, L) {
  if (ROW.menu?.btn === btn) return closeRowMenu()
  const lines = () => thereLines(motesFor(L.refs), partsNow(L.refs), { all: true })
  openRowMenu(btn, { title: L.name }, {
    entries: () => lines().map(a => ({ id: a.id, label: a.label, note: a.detail, why: a.disabled ? a.detail : '', pad: 'no' })),
    acts: Object.fromEntries(lines().map(a => [a.id, () => pressThere(a, L.refs, L.name)]))
  })
}

// The first shelf of a Mote's own page: everything that was asked of it.
function thereList (id) {
  const m = thereMotes().find(x => x.id === id)
  if (!m?.book || (!m.book.lines.length && !m.room && !m.queue.length)) return null
  const box = h('section', { class: 'dsec', id: 'asked-there' }, h('h2', {}, THERE_TEXT.title), h('div', { class: 'thereb' }, thereRows(m)))
  box.sig = thereSig(m)
  return box
}
// what a row is made of, without the words that change every few seconds
const thereSig = m => JSON.stringify([m.reach, m.queue.length, m.room, m.book.lines.map(l => { const w = askedWords(l, m.name); return [l.rid, l.name, w.press, w.fraction !== null] })])
function thereRows (m) {
  return [m.room && h('p', { class: 'small' }, THERE_TEXT.left(m.room)),
    !m.reach && m.book.lines.some(isOpen) && h('p', { class: 'small' }, THERE_TEXT.away(m.name)),
    m.queue.length > 0 && h('p', { class: 'small' }, THERE_TEXT.queue(m.queue.length)),
    m.book.lines.length > 0 && h('div', { class: 'list' }, m.book.lines.map(l => {
      const { words, press, fraction } = askedWords(l, m.name)
      const name = l.name || nameOf(l.hash) || WANT_TEXT.noName
      const run = () => pressOk(TH.moved, performance.now()) && (press === 'back' ? backThere(m, () => [l.rid]) : askThere(m, [{ hash: l.hash, name, ...(l.files && { files: l.files }) }]))
      return h('div', { class: 'row want' },
        h('div', { class: 'rmain' }, lib.has(l.hash) ? h('a', { class: 'rt', href: href.torrent(l.hash) }, name) : h('span', { class: 'rt' }, name),
          h('div', { class: 'rs' }, h('span', {}, whenLine({ who: '', at: l.at }, words))),
          fraction !== null && h('div', { class: 'meter', role: 'presentation' }, h('i', { style: { width: (fraction * 100).toFixed(1) + '%' } }))),
        press && m.reach && h('div', { class: 'ract', data: { pad: 'no' } }, h('button', { class: 'link', type: 'button', data: { k: 'ta:' + l.rid }, 'aria-label': `${THERE_TEXT.press[press]}: ${name}`, onclick: run }, THERE_TEXT.press[press])))
    }))]
}
// In place, and only when something changed: a press must not land on a row that has just moved there.
function drawThereList () {
  const r = pageRoute()
  if (r.view !== 'on') return
  const box = document.getElementById('asked-there')
  const m = thereMotes().find(x => x.id === r.id)
  if (!box !== !thereList(r.id)) return showRemote({ quiet: true })
  if (!box) return
  const rows = m.book.lines.map(l => askedWords(l, m.name))
  const sig = thereSig(m)
  if (sig === box.sig) {
    box.querySelectorAll('.row').forEach((el, n) => {
      setText(el.querySelector('.rs span'), whenLine({ who: '', at: m.book.lines[n].at }, rows[n].words))
      if (rows[n].fraction !== null) el.querySelector('.meter i').style.width = (rows[n].fraction * 100).toFixed(1) + '%'
    })
    return
  }
  TH.moved = performance.now()
  box.sig = sig
  const fk = box.contains(document.activeElement) ? document.activeElement.dataset.k : null
  box.querySelector('.thereb').replaceChildren(...thereRows(m).filter(Boolean))
  if (!fk) return
  box.tabIndex = -1 // for a row whose button went
  ;(box.querySelector(`[data-k="${CSS.escape(fk)}"]`) || box).focus({ preventScroll: true })
}

function drawDisk () {
  sayEnds()
  header({ fetching: engine.mode === 'bridge' ? fetchingWord(dlSnap()) : '' })
  if (DISK.line?.el.isConnected) drawDiskLine()
  for (const r of DISK.rows) if (r.el.isConnected) drawDiskWord(r)
  drawCorners()
  if (S.cur && V.hash === S.cur) renderDiskBar()
}
setInterval(drawDisk, 1000)

// A row's own word: kept, cached, or how far while it is fetched. alone: no line above it speaks for it too.
function diskWord (refs, alone = false) {
  const r = { el: h('span', {}), refs, alone }
  DISK.rows.push(r)
  drawDiskWord(r)
  return r.el
}
function drawDiskWord ({ el, refs, alone }) {
  const w = rowWord(diskSet(refs), { alone })
  setText(el, w.text)
  el.className = 'cs ' + w.cls
  el.hidden = !w.text
}

// One press of the line. refs: disk.js targetsOf's, or a hash alone: every file of a torrent with no file list yet.
function pressDisk (a, refs, name) {
  // before the guard below: the press done again after the choice must not count as a double one
  if (a.mode && a.mode !== 'stream' && meetsChoice(() => pressDisk(a, refs, name))) return
  // the links change under the finger: a double press must not also press what took the first one's place
  const now = Date.now(); const again = now - DISK.pressed < 400
  DISK.pressed = now
  if (again) return
  if (a.id === 'resume' || a.id === 'retry') return resumeFiles(diskSet(refs).resume)
  const whys = a.mode === 'stream' ? [] : [refs].flat().map(r => notFetched(r.h || r))
  if (whys.length && whys.every(Boolean)) return toast(whys[0])
  const by = new Map()
  const stop = a.mode === 'stream'
  let words
  let tell = say
  if (typeof refs === 'string') { by.set(refs, null); words = pressWords(a.mode, name, 0, { closed: !!gateClosed()?.known, known: !!fileStates(refs) }) } else {
    // a file another version still needs is not stopped with this one
    const plan = stop ? stopPlan(refs, { versionsOf, modeOf: p => askedMode(DISK.pending, fileCache(p.h, p.i), p.h, p.i), wholeOf: p => !!fileCache(p.h, p.i)?.ready }) : { stop: refs, stay: [] }
    for (const r of plan.stop) { if (!by.has(r.h)) by.set(r.h, []); by.get(r.h).push(r.i) }
    words = pressWords(a.mode, name, stop ? 0 : diskSet(refs).need, { stay: plan.stay.length, closed: !!gateClosed()?.known, known: refs.every(r => fileStates(r.h)) })
    if (plan.stay.length) tell = toast // seen as well as heard: less was stopped than pressed for
  }
  DISK.stops = DISK.stops.filter(s => !s.hashes.some(hh => by.has(hh)))
  const press = { n: ++DISK.n, total: by.size, failed: new Map() }
  DISK.presses.add(press)
  for (const [hash, idxs] of by) {
    if (!stop) adoptRemote(hash)
    want(DISK.pending, hash, a.mode, idxs, now)
    const e = DISK.pending.get(hash)
    if (e) { e.mine ||= lib.has(hash); e.press = press } else endAsk(hash) // taken back before the bridge had its file details
  }
  // a stop is said when it is true: at once where nothing had been started, else when the bridge has done it
  if (stop) DISK.stops.push({ hashes: [...by.keys()].filter(hh => DISK.pending.has(hh) && !DISK.pending.get(hh).resolving), words, tell }); else say(words)
  sendModes()
  drawDisk()
}

// What the last press came to, once it is over: a stop that is done, and what failed, one message for each reason.
function sayEnds () {
  const done = s => !s.hashes.some(hh => DISK.pending.has(hh))
  for (const s of DISK.stops.filter(done)) s.tell(s.words)
  DISK.stops = DISK.stops.filter(s => !done(s))
  for (const p of DISK.presses) {
    if ([...DISK.pending.values()].some(e => e.press === p)) continue
    DISK.presses.delete(p)
    for (const [why, n] of p.failed) toast(failWords(why, n, p.total), 'bad')
  }
}
function failAsk (hash, e, why) {
  e.press.failed.set(why, (e.press.failed.get(why) || 0) + 1)
  dropAsk(hash)
}
// What was asked of a torrent is over without being done: removed from the library, or refused.
function dropAsk (hash) {
  DISK.stops = DISK.stops.filter(s => !s.hashes.includes(hash))
  if (DISK.pending.delete(hash)) endAsk(hash)
}
// Nobody waits for its file details any more: the request goes too, unless the page uses the torrent otherwise.
function endAsk (hash) {
  if (DISK.asks.drop(hash) !== 'running') return
  const t = S.live.get(hash)
  if (!t || t.ready || inUse(hash)) return
  if (peekWaiting.has(hash)) { t.__wanted = false; return } // the background queue's own, which lets it go
  S.live.delete(hash); engine.destroy(t)
}
const leftLibrary = (hash, e) => e.mine && !lib.has(hash)
lib.onChange(() => { for (const [hash, e] of [...DISK.pending]) if (leftLibrary(hash, e)) dropAsk(hash) })

// Everything asked, one request at a time and in the order asked. An ask changed meanwhile (a stop) is read again
// before each request, so the last press always wins.
async function sendModes () {
  if (DISK.sending) return
  DISK.sending = true
  let sent = false
  try {
    for (let more = true; more;) {
      more = false
      for (const [hash, e] of [...DISK.pending]) {
        if (e.resolving || DISK.pending.get(hash) !== e) continue
        if (leftLibrary(hash, e)) { dropAsk(hash); continue }
        const files = fileStates(hash)
        if (!files) { e.resolving = e.queued = true; DISK.asks.add(hash, e.press.n); continue }
        const put = nextPut(DISK.pending, hash, files)
        if (!put) continue
        more = sent = true
        try {
          putTorrent(await engine.setMode(hash, put.idx, put.mode, AbortSignal.timeout(ANSWER_MS)))
          settle(DISK.pending, hash, put)
          e.late = 0
        } catch (err) {
          const still = DISK.pending.get(hash) === e
          if (err.name === 'TimeoutError') {
            const read = await readState()
            const then = afterTimeout(put, { files: fileStates(hash), read, tries: e.late = (e.late || 0) + 1 })
            if (then === 'done') settle(DISK.pending, hash, put)
            else if (then !== 'again' && DISK.pending.get(hash) === e) failAsk(hash, e, LATE[then])
          } else if (err.status === 404 && /unknown torrent/.test(err.message) && !e.again) {
            // the bridge forgot it since /state was read: get the file details, once
            e.again = true; dropTorrent(hash)
          } else if (still) failAsk(hash, e, bridgeError(err.status, err.message, { resolving: e.again, closed: gateClosed() }))
        }
        drawDisk()
      }
    }
  } finally { DISK.sending = false }
  drawDisk() // also for what needed no request
  if (!sent) return
  await C.loading
  await refreshCache()
  afterCacheChange()
}

// The bridge does not know this torrent's files: it gets them (from the library's magnet, as opening the torrent's page
// does), then what was asked is sent. Closing the page before that starts nothing.
const DETAILS_MS = 70000 // the bridge itself gives up on peers after 60 s and says so
async function fileDetails (hash) {
  const e = DISK.pending.get(hash)
  if (!e) return // stopped or removed while it waited its turn
  const over = () => DISK.pending.get(hash) !== e // stopped meanwhile, and perhaps asked again: that is another ask
  if ([...e.files.values()].every(m => m === 'stream')) { DISK.pending.delete(hash); return } // a stop of what was never started
  e.queued = false; e.at = Date.now()
  drawDisk()
  const letGo = t => { if (!t.ready && !inUse(hash) && !peekWaiting.has(hash) && S.live.get(hash) === t) { S.live.delete(hash); engine.destroy(t) } }
  try {
    if (!fileStates(hash)) {
      let t = await connect(hash)
      if (t.ready) await readState() // the page has its details: so has the bridge, though the last state read came before
      const stale = !over() && !fileStates(hash) && (t.__failed || t.ready)
      // one that failed, or is left from before the bridge forgot the torrent, asks nothing more: another takes its
      // place, unless something reads through it, which then goes on with it
      if (stale && t.ready && inHand(hash) && !netOf(hash)) await engine.fetchDetails(magnetOf(hash), AbortSignal.timeout(DETAILS_MS))
      else if (stale) {
        S.live.delete(hash); engine.destroy(t); t = await connect(hash)
      }
      t.__asked = true
      if (over()) return letGo(t)
      const came = await Promise.race([whenReady(t).then(() => true), sleep(DETAILS_MS).then(() => false)])
      // the bridge has it now. An answer that does not come says nothing about the torrent, so it is asked again.
      for (let n = 0; !over() && !fileStates(hash); n++) {
        if (n) await sleep(1000)
        if (await readState() && !came && !fileStates(hash)) { letGo(t); throw Object.assign(new Error('no metadata'), { status: 504 }) }
        if (n === 2 && !fileStates(hash)) throw new Error(LATE.failed)
      }
    }
    if (over()) return
    e.resolving = false
  } catch (err) {
    if (over()) return
    failAsk(hash, e, err.name === 'TimeoutError' ? gateClosed()?.text ?? NO_DETAILS : bridgeError(err.status, err.message, { resolving: true, closed: gateClosed() }))
  }
  drawDisk()
  sendModes()
}

async function resumeFiles (refs) {
  try {
    for (const r of refs) DL.snap = checkSnapshot(await engine.resumeDownload(r.h, r.i)) || DL.snap
  } catch (e) { toast(bridgeError(e.status, e.message), 'bad') }
  await refreshCache()
  afterCacheChange()
}

/* ---- the header's marks and words (js/topbar.js says what and where, this draws it) ---- */
const narrowBar = matchMedia(`(max-width: ${NARROW}px)`)
const HEAD = { narrow: narrowBar.matches, app: !!HOST }
narrowBar.addEventListener('change', () => header({ narrow: narrowBar.matches }))
// what: the facts that changed. Called on every tick of a download, so it writes only what differs.
function header (what) {
  Object.assign(HEAD, what)
  const m = headerModel(HEAD)
  const had = document.activeElement
  // wide: the field stands in the middle, between the two sides; narrow: the sides are no boxes (style.css .trail)
  inOrder($('#trail'), m.order.filter(id => HEAD.narrow || id !== 'search').map(id => $('#' + id)))
  if (!HEAD.narrow && $('#search').nextElementSibling !== $('#trail')) $('#trail').before($('#search'))
  for (const [box, items] of Object.entries(m.groups)) {
    inOrder($('#' + box), items.map(x => $('#' + x.id)))
    for (const x of items) {
      const el = $('#' + x.id)
      if (el.hidden === x.shown) el.hidden = !x.shown
      if (x.text != null) setText(el.querySelector('.mtext') || el, x.text)
      if (x.title != null && el.title !== x.title) el.title = x.title
      if (x.href && el.tagName === 'A' && el.getAttribute('href') !== x.href) el.setAttribute('href', x.href)
      if (x.is != null && (el.dataset.is || '') !== x.is) el.dataset.is = x.is
      if (x.icon != null && (el.dataset.icon || '') !== x.icon) el.dataset.icon = x.icon
      if (x.live != null) el.querySelector('.dot, .mring').classList.toggle('live', x.live)
    }
  }
  const late = $('#late'); const none = !m.groups.late.some(x => x.shown)
  if (late.hidden !== none) late.hidden = none
  // an element moved to its other line loses the keyboard: give it back
  if (had !== document.activeElement && had?.closest?.('.bar1')) had.focus({ preventScroll: true })
}
// Puts els last in box, in this order; one that already stands right is not touched.
function inOrder (box, els) {
  let next = null
  for (const el of els.toReversed()) {
    if (el.parentNode !== box || el.nextElementSibling !== next) box.insertBefore(el, next)
    next = el
  }
}

/* ---- the disk corner of tiles and rows, and the choice it opens (js/disk.js words and places both) ---- */
// A library may hold thousands of tiles, so a tile at rest costs nothing: its corner is made when it has something to
// say or when a pointer or the keyboard is on it, one set of listeners on #view serves them all, and a tick looks only
// at the tiles of what is being fetched.
// tiles: hash -> the tiles and rows on screen that hold a file of it; ids: a name that survives a redraw -> tile;
// of: element -> tile; was: the hashes the last tick drew; states: id -> how a tile
// stood before a redraw; done: what finished and is still to be said, whoever drew it first; menu: the open choice;
// press: a finger that is down
const DK = { tiles: new Map(), ids: new Map(), of: new WeakMap(), hover: null, focus: null, was: new Set(), menu: null, press: null, swallow: null, chosen: 0, states: new Map(), done: new Set(), warmed: { st: null, rev: -1, hashes: [] } }
const diskMenu = $('#disk-menu'); const diskVeil = $('#disk-veil')
// a view is drawn anew: what the last one held is let go
function cornersReset () { DK.states = new Map([...DK.ids].filter(([, e]) => e.state).map(([id, e]) => [id, e.state])); DK.tiles.clear(); DK.ids.clear(); DISK.rows = []; DK.hover = DK.focus = null }

/**
 * Gives a tile or a row its corner. k: its link's data-k; name; hashes: the torrents its files may lie on; refs(): the
 * files a press covers, asked only when needed, or null for a whole torrent (hash) whose file list nobody has (size: what
 * is known of it); noun, version: as disk.js has them; row: its state is told by its own words, so the corner is only the way in
 */
function withCorner (el, { k, name, hashes, refs, hash = null, size = 0, noun = '', version = '', row = false }) {
  let n = 0
  while (DK.ids.has(`dk:${k}#${n}`)) n++ // one album on two shelves is two tiles
  const e = { el, id: `dk:${k}#${n}`, name, refs, hash, size, noun, version, row, state: null, box: null, btn: null, key: '' }
  e.state = DK.states.get(e.id) || null
  DK.ids.set(e.id, e); DK.of.set(el, e)
  let last = null; let known = false
  for (const hh of hashes) {
    if (hh === last) continue
    last = hh
    const set = DK.tiles.get(hh)
    if (set) set.add(e); else DK.tiles.set(hh, new Set([e]))
    known ||= !!cacheTorrent(hh) || DISK.pending.has(hh)
  }
  if (row) {
    if (!el.querySelector('.ract')) el.append(h('div', { class: 'ract dkonly' }))
  }
  if ((known || row) && controls() === 'controls') drawCorner(e)
  return el
}
const cornerRefs = e => e.refs() || wholeRef(e.hash, e.size, DISK.pending)
// a catalog item's corner. rs: the refs its torrents are read from
const itemCorner = (item, kind, { noun = '', version = '', rs = item.refs } = {}) => ({ hashes: (rs || []).map(r => r.h), refs: () => diskRefs(item, kind), noun, version })
const versionWord = v => v?.resolution || v?.label || ''
// a torrent's: every file, by the library's list, else (none yet, or only half read) the bridge's
function torrentCorner (en) {
  return {
    hashes: [en.h],
    hash: en.h,
    size: en.size || 0,
    refs: () => torrentRefs(en, cacheTorrent(en.h)?.files)
  }
}

// A tile whose corner cannot be drawn stands without it, and the view opens all the same.
const drawCorner = e => drawnOr(e, () => paintCorner(e), () => {
  e.box?.remove(); e.sr?.remove(); e.box = e.btn = e.sr = null; e.key = ''
  e.el.classList.remove('lift', 'said')
}, err => console.error('Mote could not draw the corner of a tile:', err))
function paintCorner (e) {
  const st = diskSet(cornerRefs(e))
  const w = cornerWords(st, { noun: e.noun })
  const quiet = e.row || w.cls === 'idle'
  const was = e.state
  e.state = st.state
  if (quiet && !e.row && e !== DK.hover && e !== DK.focus && e !== DK.menu?.e) {
    e.box?.remove(); e.box = e.btn = null; e.key = ''
    e.el.classList.remove('lift')
  } else {
    if (!e.box) {
      e.box = h('span', { class: 'dkw' })
      if (e.row) e.el.querySelector('.ract').prepend(e.box); else (e.el.querySelector('a') || e.el.lastChild).after(e.box)
    }
    const glyph = quiet || st.state === 'fetching'
    const k = [w.button, glyph].join()
    if (k !== e.key) {
      e.key = k
      const had = e.btn && e.btn === document.activeElement
      e.text = h('span', {})
      // kept: a mark, not a button; there is nothing left to choose
      e.btn = w.button
        ? h('button', { type: 'button', data: { k: e.id, pad: 'no' }, 'aria-haspopup': 'menu', 'aria-expanded': String(DK.menu?.e === e) }, glyph && icon('download'), e.text)
        : h('span', { 'aria-hidden': 'true' }, e.text)
      e.box.replaceChildren(e.btn)
      if (had) (w.button ? e.btn : e.el.querySelector('a, .rt'))?.focus({ preventScroll: true })
    }
    e.btn.className = 'dk ' + (quiet ? 'idle' : w.cls) + (DK.menu?.e === e ? ' open' : '')
    setText(e.text, quiet ? '' : w.text)
    if (w.percent != null && !quiet) e.btn.style.setProperty('--p', w.percent); else e.btn.style.removeProperty('--p')
    if (w.button) {
      const label = w.cls === 'idle' ? 'Warm or keep: ' + e.name : e.name + ': ' + w.said
      if (e.btn.getAttribute('aria-label') !== label) { e.btn.setAttribute('aria-label', label); e.btn.title = w.cls === 'idle' ? 'Warm or keep' : w.said }
    }
  }
  if (e.row) return
  if (!quiet) e.el.classList.remove('lift'); else if (e.btn) liftTitle(e)
  e.el.classList.toggle('said', !quiet)
  // the link's own name carries it too, for who does not reach the corner; nothing is announced
  if (quiet) { e.sr?.remove(); e.sr = null } else {
    if (!e.sr) { e.sr = h('span', { class: 'sr' }); e.el.querySelector('.t')?.append(e.sr) }
    setText(e.sr, ', ' + w.said)
  }
  const words = !tv && finishWords(was, st, e.name)
  if (words) DK.done.add(words)
}

// A made cover's title goes up a little, only where the glyph would stand on its last words.
function liftTitle (e) {
  if (e.el.classList.contains('lift')) return
  const t = e.el.querySelector('.art .gt, .art .tt')
  if (!t) return
  const r = document.createRange(); r.selectNodeContents(t)
  if (covers(e.btn.getBoundingClientRect(), [...r.getClientRects()], t.getBoundingClientRect().bottom)) e.el.classList.add('lift')
}

// Every message of the bridge and every second: the tiles of what is being fetched, was a moment ago, or was asked for.
function drawCorners () {
  if (controls() !== 'controls') { if (DK.menu) closeChoice(false); return }
  const now = new Set(DISK.pending.keys())
  const dl = dlSnap()
  if (dl) { for (const it of dl.items) if (it.files.some(f => f.why === 'warm' || f.why === 'keep')) now.add(it.infoHash) } else for (const hh of fetchedHashes()) now.add(hh)
  const es = new Set()
  for (const hashes of [now, DK.was]) for (const hh of hashes) for (const e of DK.tiles.get(hh) || []) if (e.el.isConnected) es.add(e)
  DK.was = now
  for (const e of es) drawCorner(e)
  if (DK.done.size) { say([...DK.done].join('. ')); DK.done.clear() }
  if (DK.menu) { followChoice(); drawChoice() }
}
// what /state says is warmed or kept and not whole, for a bridge that sends no list of it; read once per answer
function fetchedHashes () {
  const w = DK.warmed
  if (w.st !== C.state || w.rev !== C.rev) Object.assign(w, { st: C.state, rev: C.rev, hashes: C.state.torrents.filter(t => t.files.some(f => f.mode !== 'stream' && !f.complete)).map(t => t.infoHash) })
  return w.hashes
}

// The tile under the pointer and the one with the keyboard have their corner.
function cornerAt (what, el) {
  const e = DK.of.get(el?.closest?.('.tile, .row')) || null
  const old = DK[what]
  if (e === old) return
  DK[what] = e
  if (controls() !== 'controls') return
  for (const x of [old, e]) if (x && !x.row && x.el.isConnected) drawCorner(x)
}
view.addEventListener('pointerover', ev => { if (ev.pointerType !== 'touch') cornerAt('hover', ev.target) })
view.addEventListener('pointerleave', () => cornerAt('hover', null))
view.addEventListener('focusin', ev => cornerAt('focus', ev.target))
// the window itself losing the focus leaves it where it is: a corner taken away then could not get it back
view.addEventListener('focusout', ev => { if (!view.contains(ev.relatedTarget) && !view.contains(document.activeElement)) cornerAt('focus', null) })

/* the choice: one popover under what opened it, a sheet at the foot of a phone's screen */

// from: 'corner' or 'link', where focus goes back to; at: a right click's place in the tile. -> whether it opened
function openChoice (e, { from = 'corner', at = null } = {}) {
  if (controls() !== 'controls' || !e.el.isConnected) return false
  if (DK.menu) closeChoice(false)
  if (!choices(diskSet(cornerRefs(e))).length) return false // all kept: nothing to choose
  DK.menu = { e, from, at, key: '' }
  drawCorner(e)
  e.btn?.setAttribute('aria-expanded', 'true')
  Object.assign(diskMenu.style, { left: '0', top: '0' }) // where the last one stood may be off this window, and widen it
  diskMenu.hidden = false
  drawChoice()
  placeChoice()
  ;(diskMenu.querySelector('.di:not([aria-disabled="true"])') || diskMenu.querySelector('.di'))?.focus({ preventScroll: true })
  return true
}
function drawChoice () {
  const m = DK.menu; const { e } = m
  const refs = cornerRefs(e)
  const st = diskSet(refs)
  const remote = remoteOnly(refs)
  const elsewhere = remote ? 0 : new Set(refs.filter(r => !acts(r.h)).map(r => r.u)).size
  const motes = st.state === 'kept' ? [] : motesFor(e.refs() || e.hash)
  const there = thereLines(motes, partsNow(e.refs() || e.hash), { all: m.all })
  const note = there.some(a => !a.disabled) ? askNoteNow(motes) : ''
  const list = [...openLines(choices(st, fitsDisk(st, diskRoom(st)), { noun: e.noun, remote })), ...there]
  const nobody = st.hashes.length === 1 && markView(HL.cache.get(st.hashes[0]), HL.me, 0).r?.band === 'nobody'
  const head = headWords(st, { version: e.version, noun: e.noun, origin: remote ? badgeFor({ refs }) : '', nobody, elsewhere })
  const key = e.id + list.map(a => a.id).join() + note
  const was = m.key
  if (key !== m.key) {
    if (m.key) m.changed = Date.now()
    m.key = key
    const at = [...diskMenu.querySelectorAll('.di')].indexOf(document.activeElement)
    m.words = h('span', {}); m.bar = h('i')
    m.meter = h('div', { class: 'meter', role: 'presentation' }, m.bar)
    m.items = list.map(a => h('button', { type: 'button', class: 'di' + (a === there[0] ? ' first' : ''), role: 'menuitem', tabindex: '-1', onclick: ev => choose(a, ev) }, h('b', {}, a.label), h('span', {})))
    const items = h('div', { role: 'menu', 'aria-labelledby': 'disk-menu-h' }, m.items)
    m.filling = true // the item with the focus goes: that is no way out of the menu
    diskMenu.replaceChildren(h('div', { class: 'dh', id: 'disk-menu-h' }, h('b', { dir: 'auto' }, e.name), m.words, m.meter), items, note && h('p', { class: 'dnote' }, note))
    if (at >= 0) m.items[Math.min(at, m.items.length - 1)].focus({ preventScroll: true })
    m.filling = false
  }
  setText(m.words, head)
  m.meter.hidden = st.state !== 'fetching'
  m.bar.style.width = (st.fraction * 100).toFixed(1) + '%'
  list.forEach((a, n) => {
    const b = m.items[n]
    setText(b.lastChild, a.detail)
    if (a.disabled) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled')
    // what adds to the library is the owner's own press, as on the item's page
    b.dataset.pad = a.mote || a.id === 'onMore' || (remote || elsewhere) && (a.mode === 'warm' || a.mode === 'keep') ? 'no' : 'target'
  })
  if (key !== was && was) placeChoice() // it grew or shrank: still inside the window
}
function choose (a, ev) {
  if (ev.currentTarget.getAttribute('aria-disabled') === 'true' || Date.now() - (DK.menu.changed || 0) < SETTLE) return
  const { e } = DK.menu
  if (a.id === 'onMore') { DK.menu.all = true; return drawChoice() }
  if (ev.detail) DK.chosen = Date.now()
  if (a.mote) pressThere(a, e.refs() || e.hash, e.name); else pressDisk(a, e.refs() || e.hash, e.name)
  if (DK.menu) closeChoice()
}
function placeChoice () {
  const { e, at } = DK.menu
  const tile = e.el.getBoundingClientRect()
  let r = e.btn?.getBoundingClientRect()
  if (at) r = { left: tile.left + at.x, right: tile.left + at.x, top: tile.top + at.y, bottom: tile.top + at.y }
  else if (!r?.width) { // no corner is drawn for a finger: where it would stand
    const art = (e.el.querySelector('.art') || e.el).getBoundingClientRect()
    r = { left: art.right - 32, right: art.right - 8, top: art.bottom - 32, bottom: art.bottom - 8 }
  }
  placeMenu(diskMenu, r)
}
function placeMenu (menu, r) {
  const w = document.documentElement.clientWidth
  menu.classList.toggle('sheet', isSheet(w)) // before it is measured: a sheet is as wide as the window
  const over = dock.classList.contains('full') // the menu of the song it shows
  const p = menuPlace(r, { w: menu.offsetWidth, h: menu.offsetHeight }, {
    w, h: innerHeight, top: over ? 0 : $('header.top').getBoundingClientRect().bottom, bottom: over || dock.hidden ? 0 : dock.offsetHeight
  })
  diskVeil.hidden = !p.sheet
  if (p.sheet) LAYERS.open(shutMenus)
  // in the page, not on the window: it scrolls with its tile
  Object.assign(menu.style, p.sheet ? { left: '', top: '' } : { left: p.left + scrollX + 'px', top: p.top + scrollY + 'px' })
}
// A phone's Back closes a menu's sheet, and the playing view and its queue (layers.js).
const LAYERS = createLayers(history)
const shutMenus = () => { closeChoice(); closeRowMenu() }
addEventListener('popstate', () => LAYERS.popped())
// After a redraw the choice belongs to the new tile of the same name; without one it closes.
function followChoice () {
  followRowMenu()
  const m = DK.menu
  if (!m || m.e.el.isConnected) return
  const e = DK.ids.get(m.e.id)
  if (!e?.el.isConnected) return closeChoice(false)
  m.e = e
  drawCorner(e)
  placeChoice()
}
function closeChoice (refocus = true) {
  const m = DK.menu
  if (!m) return
  DK.menu = null
  diskMenu.hidden = diskVeil.hidden = true
  LAYERS.shut(shutMenus)
  diskMenu.replaceChildren()
  const { e } = m
  if (!e.el.isConnected) return
  if (refocus) focusCorner(e, m.from)
  drawCorner(e)
  e.btn?.setAttribute('aria-expanded', 'false')
}
function focusCorner (e, from) {
  const link = e.el.querySelector('a, .rt')
  link?.focus({ preventScroll: true }) // on the tile, so its corner is drawn
  if (from === 'corner' && e.btn?.matches('button')) e.btn.focus({ preventScroll: true })
}

diskMenu.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' || ev.key === 'Tab') { ev.preventDefault(); ev.stopPropagation(); return closeChoice() }
  const items = [...diskMenu.querySelectorAll('.di')]
  const to = rovingIndex(ev.key, items.indexOf(document.activeElement), items.length, { vertical: true })
  if (to == null) return
  ev.preventDefault(); ev.stopPropagation()
  items[to].focus()
})
diskMenu.addEventListener('focusout', ev => {
  const m = DK.menu
  if (!m || m.filling || m.e.btn?.contains(ev.relatedTarget)) return // a press on its own corner: the click closes it
  if (menuClosesOnFocusOut(true, diskMenu.contains(ev.relatedTarget))) closeChoice(false)
})
diskVeil.addEventListener('click', () => { closeChoice(); closeRowMenu() })
addEventListener('resize', () => { if (DK.menu) placeChoice() }, { passive: true })
document.addEventListener('pointerdown', ev => {
  DK.swallow = null
  // a press on its own corner closes it by the click
  if (!DK.menu || ev.target === diskVeil || diskMenu.contains(ev.target) || DK.menu.e.btn?.contains(ev.target)) return
  closeChoice()
  if (ev.button === 0) DK.swallow = { el: view } // that press only closes: it opens no tile
}, true)

// One listener for every corner; a click that ends a long press or closed the choice, or the second of a double press on
// it, opens nothing: the tile lies right under it. A key's click (detail 0) has no press before it.
view.addEventListener('click', ev => {
  const held = DK.swallow; DK.swallow = null
  if ((ev.detail && held?.el.contains(ev.target)) || (ev.detail > 1 && Date.now() - DK.chosen < 500)) { ev.preventDefault(); ev.stopPropagation(); return }
  const b = ev.target.closest?.('button.dk')
  if (!b) return
  const e = DK.of.get(b.closest('.tile, .row'))
  if (DK.menu?.e === e) closeChoice(); else openChoice(e)
}, true)
/* the menu at the end of a row (rowmenu.js says what is in it): the same popover, or the same sheet */
const rowMenuEl = $('#row-menu')
const ROW = { menu: null } // { btn, k: its focus key }
const ROW_ACTS = {
  'play-next': t => queueSong(t.ref, true),
  'queue-add': t => queueSong(t.ref),
  'list-add': t => chooseList([namedSong(t.ref, t)], t.title),
  share: t => openShare(t.ref.h, t.ref.i, audio.currentTime > 5 ? audio.currentTime : 0),
  download: t => saveFile(t.ref.h, t.ref.i),
  speed: () => pickRate(),
  hear: () => { lib.setPref('hear', hearOn() ? 0 : null); toast(hearOn() ? 'The picture follows the sound' : 'The picture goes by the song’s clock'); lookStage() },
  stop: () => onItsWay() ? cancelOpening() : stopAudio()
}
// ctx: what rowMenu is told of the row, and acts: { [id]: what an entry does here instead }. k: the button's focus key
const rowMenuBtn = (t, ctx, k = 'm:' + key(t.ref.h, t.ref.i)) => {
  const b = ib('more', 'More for ' + t.title, () => ROW.menu?.btn === b ? closeRowMenu() : openRowMenu(b, t, ctx), { cls: 'more', tip: 'More', 'aria-haspopup': 'menu', 'aria-expanded': 'false', data: { k } })
  return b
}
const rowEntries = ctx => ctx.entries ? ctx.entries() : rowMenu({ ...ctx, queueFull: S.queue.length >= PO.QUEUE_MAX, dockEmpty: !dockHolds() })
// Open while the queue gets full or gets room again: its entries say so in place.
function tellRowMenu () {
  if (!ROW.menu) return
  for (const { id, why, note } of rowEntries(ROW.menu.ctx)) {
    const b = rowMenuEl.querySelector(`[data-k="${id}"]`)
    if (!b) continue
    if (why) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled')
    b.lastChild.textContent = why || note || ''
  }
}
function openRowMenu (btn, t, ctx = { kind: 'song' }) {
  closeRowMenu(false)
  const list = rowEntries(ctx)
  ROW.menu = { btn, k: btn.dataset.k, ctx }
  btn.setAttribute('aria-expanded', 'true')
  const act = ({ id }) => {
    if (rowEntries(ctx).find(a => a.id === id)?.why) return
    actAfter({ sheet: LAYERS.has(shutMenus), close: closeRowMenu, left: fn => addEventListener('popstate', () => fn(), { once: true }), run: () => (ctx.acts?.[id] || ROW_ACTS[id])(t) })
  }
  rowMenuEl.replaceChildren(
    h('div', { class: 'dh', id: 'row-menu-h' }, h('b', { dir: 'auto' }, t.title)),
    h('div', { role: 'menu', 'aria-labelledby': 'row-menu-h' }, list.map(a => h('button', { type: 'button', class: 'di', data: { k: a.id, ...(a.pad && { pad: a.pad }) }, role: 'menuitem', tabindex: '-1', 'aria-disabled': a.why ? 'true' : null, onclick: () => act(a) }, h('b', {}, a.label), h('span', {}, a.why || a.note)))))
  Object.assign(rowMenuEl.style, { left: '0', top: '0' }) // where the last one stood may be off this window, and widen it
  rowMenuEl.hidden = false
  placeMenu(rowMenuEl, btn.getBoundingClientRect())
  rowMenuEl.querySelector('.di').focus({ preventScroll: true })
}
function closeRowMenu (refocus = true) {
  const m = ROW.menu
  if (!m) return
  ROW.menu = null
  rowMenuEl.hidden = diskVeil.hidden = true
  LAYERS.shut(shutMenus)
  m.btn.setAttribute('aria-expanded', 'false')
  if (refocus) m.btn.focus({ preventScroll: true })
}
// After a redraw the menu belongs to the same song's new button; without one it closes.
function followRowMenu () {
  const m = ROW.menu
  if (!m || m.btn.isConnected) return
  const b = view.querySelector(`[data-k="${CSS.escape(m.k)}"]`)
  if (!b) return closeRowMenu(false)
  m.btn = b
  b.setAttribute('aria-expanded', 'true')
  placeMenu(rowMenuEl, b.getBoundingClientRect())
}
rowMenuEl.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' || ev.key === 'Tab') { ev.preventDefault(); ev.stopPropagation(); return closeRowMenu() }
  const items = [...rowMenuEl.querySelectorAll('.di')]
  const to = rovingIndex(ev.key, items.indexOf(document.activeElement), items.length, { vertical: true })
  if (to == null) return
  ev.preventDefault(); ev.stopPropagation()
  items[to].focus()
})
rowMenuEl.addEventListener('focusout', ev => {
  if (ROW.menu && !ROW.menu.btn.contains(ev.relatedTarget) && menuClosesOnFocusOut(true, rowMenuEl.contains(ev.relatedTarget))) closeRowMenu(false)
})
addEventListener('resize', () => { if (ROW.menu) placeMenu(rowMenuEl, ROW.menu.btn.getBoundingClientRect()) }, { passive: true })
addEventListener('hashchange', () => closeRowMenu(false))
document.addEventListener('pointerdown', ev => {
  if (!ROW.menu || ev.target === diskVeil || rowMenuEl.contains(ev.target) || ROW.menu.btn.contains(ev.target)) return
  closeRowMenu()
  if (ev.button === 0) DK.swallow = { el: view } // that press only closes, as with the choice
}, true)

// What has a use of its own under a right click or a held finger: a row's other buttons and links, and selected text.
function ownUse (e, ev) {
  const b = ev.target.closest?.('button, a, input, select')
  if (e.row && b && !b.matches('.dk, .rt')) return true
  const s = getSelection()
  if (!s || s.isCollapsed) return false
  // by its place: a row's link lies over the row's words, so the event never names them
  return [...s.getRangeAt(0).getClientRects()].some(r => ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom)
}
// right click, the menu key, Shift+F10, and the long press as Android tells it. With Shift the browser's own menu comes.
view.addEventListener('contextmenu', ev => {
  const e = DK.of.get(ev.target.closest?.('.tile, .row'))
  if (!e || (ev.button === 2 && ev.shiftKey) || ownUse(e, ev)) return
  const touch = ev.pointerType === 'touch' || !!DK.press
  if (touch && DK.menu?.e === e) return ev.preventDefault() // the hold below was first
  const r = e.el.getBoundingClientRect()
  const from = ev.target.closest('button.dk') ? 'corner' : 'link'
  if (!openChoice(e, { from, at: ev.button === 2 && !touch ? { x: ev.clientX - r.left, y: ev.clientY - r.top } : null })) return
  ev.preventDefault()
  if (touch) { letGo(); DK.swallow = e }
})
const letGo = () => { clearTimeout(DK.press?.timer); DK.press = null }
view.addEventListener('pointerdown', ev => {
  letGo()
  const e = ev.pointerType === 'touch' && ev.isPrimary && DK.of.get(ev.target.closest?.('.tile, .row'))
  if (!e || ownUse(e, ev)) return
  const p = DK.press = { e, on: ev.target, x: ev.clientX, y: ev.clientY, dx: 0, dy: 0, at: performance.now() }
  p.timer = setTimeout(() => {
    if (DK.press !== p || !longPress({ ms: performance.now() - p.at + 1, dx: p.dx, dy: p.dy })) return
    letGo()
    const now = p.e.el.isConnected ? p.e : DK.ids.get(p.e.id) // redrawn under the finger
    if (!now || !openChoice(now, { from: 'link' })) return
    DK.swallow = now
    // the finger's end is no press: no click, and the focus stays in the choice
    p.on.addEventListener('touchend', x => { if (x.cancelable) x.preventDefault() }, { once: true })
  }, HOLD.ms)
}, { passive: true })
view.addEventListener('pointermove', ev => {
  const p = DK.press
  if (!p) return
  p.dx = ev.clientX - p.x; p.dy = ev.clientY - p.y
  if (Math.hypot(p.dx, p.dy) >= HOLD.slop) letGo()
}, { passive: true })
for (const t of ['pointerup', 'pointercancel']) view.addEventListener(t, letGo, { passive: true })

const copyText = async (text, what = 'Copied') => {
  try { await navigator.clipboard.writeText(text); toast(what) } catch { toast('Could not copy. Select the text instead.', 'bad') }
}
// A kept file's location: text that can be selected and copied (the page cannot open folders).
const pathText = (p, label = 'Copy location') => h('span', { class: 'kpath' },
  h('code', { class: 'mono' }, p), ' ', h('button', { class: 'link', type: 'button', 'aria-label': label + ': ' + p, onclick: () => copyText(p, 'Location copied') }, 'copy'))

// A yes/no dialog. buttons: [{ label, run, danger }]; resolves when one runs or the dialog closes.
// -> close()
function confirmBox (title, body, buttons, no = 'cancel') {
  const close = modal(h('h3', {}, title), ...body,
    h('div', { class: 'foot' + (buttons.length > 1 ? ' wraps' : '') }, h('span', {}),
      h('span', { class: 'acts' },
        h('button', { class: 'btn sm sec', type: 'button', onclick: () => close() }, buttons.length ? no : 'close'),
        // padNo: a choice only someone at this device makes (a remote is refused it, pad-tv.js)
        // later: it acts only after so many ms, for a dialog that comes by itself
        ...buttons.map(b => {
          const el = h('button', { class: 'btn sm' + (b.danger ? ' danger' : b.quiet ? ' sec' : ''), type: 'button', id: b.id || null, data: b.padNo ? { pad: 'no' } : null, onclick: () => { close(); b.run() } }, b.label)
          if (b.later) { el.disabled = true; setTimeout(() => { el.disabled = false }, b.later) }
          return el
        }))))
  return close
}

// "drop cached data": the cache only. The library entry, the magnet and kept files stay.
function dropCached (hash) {
  const sum = torrentSummary(cacheTorrent(hash), liveOf(hash))
  const name = lib.get(hash)?.n || cacheTorrent(hash)?.name || hash.slice(0, 12)
  confirmBox('drop cached data?', [
    h('p', {}, `${fmtBytes(sum.cached)} of ${name} is deleted from the bridge cache. The library entry, its share link`, sum.keptFiles ? ' and kept files stay.' : ' stay.'),
    h('p', {}, 'Playing it again fetches from peers.')
  ], [{
    label: 'drop',
    danger: true,
    run: async () => {
      try { await engine.dropCache(hash); toast('Cached data dropped') } catch (e) { toast(bridgeError(e.status, e.message), 'bad') }
      await refreshCache(); afterCacheChange()
    }
  }])
}

// "delete file": one kept file, always confirmed. The torrent stays and can stream it again.
function deleteKept (hash, idx) {
  const f = cacheTorrent(hash)?.files?.[idx]
  const name = (f?.path || '').split('/').pop() || 'this file'
  const sharers = versionsOf({ h: hash, i: idx })?.filter(v => v.parts.some(p => p.h === hash && p.i === idx)).length || 0
  confirmBox('delete kept file?', [
    h('p', {}, h('strong', {}, name), ' is deleted from disk:'),
    f?.localPath && h('p', { class: 'mono path' }, f.localPath),
    sharers > 1 && h('p', {}, `${sharers} versions of this film use this file.`),
    h('p', {}, 'The torrent stays in the library and can stream the file again.')
  ], [{
    label: 'delete file',
    danger: true,
    run: async () => {
      try { await engine.deleteKept(hash, idx); toast('Kept file deleted') } catch (e) { toast(bridgeError(e.status, e.message), 'bad') }
      await refreshCache(); afterCacheChange()
    }
  }])
}

// "remove": forget the torrent in the library and, with the bridge, its cached data and record.
// Asks first when anything is on disk; kept files need an explicit choice.
async function removeTorrent (hash, done = () => {}) {
  const name = lib.get(hash)?.n || cacheTorrent(hash)?.name || hash.slice(0, 12)
  const marked = markedBooks().filter(f => f.b === hash && f.m.length)
  const stays = stayWords(countMarks(marked.flatMap(f => f.m)), marked.length) // '' without marks in its books
  let too = false
  const tooTick = stays && [
    h('label', { class: 'opt marktoo' }, h('input', { type: 'checkbox', data: { pad: 'no' }, onchange: ev => { too = ev.target.checked } }), h('span', {}, CLEAR_TEXT.too, h('small', { class: 'small' }, CLEAR_TEXT.everywhere + ' ' + CLEAR_TEXT.placeToo))),
    saveFirst(marked)]
  const marksGo = async () => { if (too) await clearBooks(marked, false) }
  if (engine.mode !== 'bridge') {
    const go = () => { release(hash); lib.remove(hash); marksGo(); done() }
    if (stays) confirmBox('remove torrent?', [h('p', {}, h('strong', {}, name)), h('p', {}, 'The torrent leaves your library. ' + stays), ...tooTick], [{ label: 'remove', danger: true, run: go }]); else go()
    return
  }
  await refreshCache()
  const finish = async kept => {
    release(hash) // a torrent being played cannot be deleted (409)
    try {
      await engine.forgetTorrent(hash, kept)
    } catch (e) {
      if (e.status === 409 && /kept files/.test(e.message)) { await refreshCache(); return ask(forgetPlan(cacheTorrent(hash))) }
      if (e.status !== 404) { toast(bridgeError(e.status, e.message), 'bad'); return } // 404: the bridge never had it
    }
    lib.remove(hash)
    await marksGo()
    await refreshCache()
    done()
  }
  const ask = plan => confirmBox('remove torrent?', [
    h('p', {}, h('strong', {}, name)),
    h('p', {}, plan.cached > 0
      ? `It leaves the library, and the bridge deletes its ${fmtBytes(plan.cached)} of cached data and its record of the magnet.`
      : 'It leaves the library, and the bridge forgets its record of the magnet.'),
    stays && h('p', {}, stays),
    ...(tooTick || []),
    plan.kept.length > 0 && h('p', {}, plural(plan.kept.length, 'kept file') + ' on disk:'),
    plan.kept.length > 0 && h('ul', { class: 'kept' }, plan.kept.map(k => h('li', {}, h('span', { class: 'mono path' }, k.localPath || k.path), ' · ', fmtBytes(k.length))))
  ], plan.kept.length
    ? [{ label: 'remove, keep files', run: () => finish('leave') }, { label: 'remove and delete files', danger: true, run: () => finish('delete') }]
    : [{ label: 'remove', danger: true, run: () => finish(null) }])
  const plan = forgetPlan(cacheTorrent(hash))
  if (plan.confirm || stays) ask(plan); else finish(null)
}

/* -------------------------------------------- peek: covers and tags from inside the files */

// peek.js decides what to read and how much; this carries it out. A torrent is read when it is
// opened (as always) and, in the background, as soon as it is in the library: connected without
// selecting anything, a few bytes read from each chosen file, then let go again (rule: never a whole
// file, never kept: pictures become small JPEG thumbnails, tags go into the index).
const peekVisit = meter(LIMITS.visitBytes)
const peeking = new Map() // hash -> the pass in flight
const peekRelease = new Set() // gc skipped these while they were peeked: let them go when the pass ends
const peekWaiting = new Set() // connected by the background queue, which lets them go itself
const peekOn = () => lib.pref('peek') !== 0
const peekBusy = hash => S.cur === hash || S.play?.hash === hash || S.video?.hash === hash || S.saving.has(hash) || [...S.dl.keys()].some(k => k.startsWith(hash))
const peekStats = { bytes: 0, torrents: 0, files: 0, pictures: 0, failed: 0 } // for automated checks
function peekTorrent (t) {
  const hash = t.infoHash
  if (peeking.has(hash)) return peeking.get(hash)
  const run = peekPass(t).catch(err => {
    if (err?.deferred) return 'deferred'
    peekStats.failed++; if (!(err instanceof PeekLimit) && !(err instanceof ShortRead)) console.warn('peek', err)
  })
    .finally(() => {
      peeking.delete(hash)
      // gc wanted it gone meanwhile and nobody opened, plays or saves it since: let it go, so nothing
      // else is fetched (a torrent someone else connected, say a download handed to the browser, stays)
      if (peekRelease.delete(hash) && !peekBusy(hash) && !peekWaiting.has(hash) && S.live.get(hash) === t) { S.live.delete(hash); engine.destroy(t) }
    })
  peeking.set(hash, run)
  return run
}
async function peekPass (t) {
  const hash = t.infoHash
  const open = () => S.cur === hash
  const bridge = engine.mode === 'bridge'
  // wait for a peer (or a web seed) before spending anything; one that never comes is tried next visit
  for (let i = 0; i < LIMITS.metadataMs / 1000 && t.numPeers === 0 && !t.destroyed; i++) await sleep(1000)
  // the bridge pauses a torrent it holds whole (no peers) and still reads it from disk; a dead one
  // there fails its first read instead
  if (t.destroyed || (t.numPeers === 0 && !bridge)) throw new ShortRead(1, 0)
  const e = await lib.loadDetail(hash)
  if (!e?.files) return
  const plan = planTorrent(e, { limit: open() ? LIMITS.filesOpen : bridge ? LIMITS.filesBridge : LIMITS.filesInPage, cover: i => lib.isCover(hash, i), may: i => !netOf(hash) || !!fileCache(hash, i)?.ready })
  const tm = peekVisit.child(LIMITS.torrentBytes, 'torrent')
  const torrent = { meter: tm, pieceLength: bridge ? 0 : t.pieceLength, seen: new Set() }
  const readerOf = i => metered(fileReader(t.files[i], LIMITS.readMs), { length: t.files[i].length, offset: bridge ? 0 : t.files[i].offset }, torrent)
  // never next to a film in the theater, and the open torrent never competes with its own playback
  // and nothing while a stream is still missing data, here or (through the bridge) anywhere
  const holdForPlayback = async () => { while ((S.video || (open() && S.play) || backgroundHold()) && !t.destroyed) await sleep(2000) }
  peekStats.torrents++
  try {
    // sidecar pictures (poster.jpg, cover.jpg, the one picture of a book's folder): for every bare file there
    for (const a of plan.art) {
      if (t.destroyed) return
      await holdForPlayback()
      const f = t.files[a.i]
      const bytes = await readerOf(a.i)(0, f.length)
      const th = imageType(bytes) ? await thumbnail(new Blob([bytes]), 320) : null
      if (!th) continue
      peekStats.pictures++
      const cur = lib.get(hash)
      if (a.scope === 'entry' && !cur?.th) lib.setThumb(hash, null, th)
      // a cover: it takes the place of a frame captured while the file played, never of another cover. A picture
      // that is no one file's cover (a box set's beside several films) only fills a file without a picture.
      cur?.files?.forEach((x, i) => {
        if ((x.m.kind !== 'audio' && x.m.kind !== 'video' && x.m.type !== 'ebook') || dirOf(x.p) !== a.dir) return
        if (sidecarCover(cur.files, a, i)) { if (takesCover(!!x.th, lib.isCover(hash, i))) lib.setThumb(hash, i, th, { cover: true }) } else if (!x.th && sidecarFills(cur.files, a, i)) lib.setThumb(hash, i, th)
      })
    }
    for (const c of plan.cards ?? []) {
      if (t.destroyed) return
      await holdForPlayback()
      const { saidByOpf } = await import('./peekbook.js')
      const said = saidByOpf(await readerOf(c.i)(0, t.files[c.i].length))
      // what the book's own file says later goes before this
      for (const i of c.to) {
        if (!/\.epub$/i.test(t.files[i].path)) learnText(hash, i, said ?? { learn: { tg: 2 } }); else if (said) learnText(hash, i, { ...said, learn: { ...said.learn, tg: undefined } })
      }
    }
    for (const i of plan.files) {
      if (t.destroyed) return
      await holdForPlayback()
      await peekFile(t, i, readerOf(i))
      if (S.cur === hash) updateRow(hash, i)
    }
  } catch (err) {
    if (err?.status === 503) throw deferred() // the bridge: a stream started meanwhile; read it later
    throw err
  } finally { peekStats.bytes = peekVisit.spent }
}

// One file: its tags and its own picture. A read cut short (slow peers) or refused by a cap throws and
// leaves the file unmarked, to be read another time; anything the file itself holds (or lacks) marks it.
async function peekFile (t, i, read) {
  const hash = t.infoHash
  let r = null
  let failed = null // what the transport threw (slow peers, a cap, a stream that broke): not the file's fault
  const tracked = (start, length) => read(start, length).catch(err => { failed = err; throw err })
  if (/\.epub$/i.test(t.files[i].path || t.files[i].name)) return peekText(t, i, tracked, () => failed)
  try { r = await readTags(t.files[i], { read: tracked }) } catch (err) {
    if (err === failed && !(err instanceof PeekLimit && err.scope === 'file')) throw err
    // a file cap or a parser that choked on a stranger's bytes: that is what this file is
  }
  const f = lib.get(hash)?.files?.[i]
  if (!f) return
  peekStats.files++
  lib.learn(hash, i, learnedFrom(r, f.m, f.p))
  if (!r?.picture || !takesCover(!!f.th, lib.isCover(hash, i))) return
  const bytes = new Uint8Array(await r.picture.arrayBuffer())
  const type = imageType(bytes)
  const th = type ? await thumbnail(new Blob([bytes], { type }), 240, 0.75) : null
  if (th) { peekStats.pictures++; lib.setThumb(hash, i, th, { cover: true }) }
}

// A book to read: its details and its own cover, from its end, its package file and the picture.
async function peekText (t, i, read, failed) {
  const hash = t.infoHash
  const { peekBook } = await import('./peekbook.js')
  let r
  try { r = await peekBook(read, t.files[i].length) } catch (err) {
    if (err !== failed() || !(err instanceof PeekLimit && err.scope === 'file')) throw err
    r = { learn: { tg: 2 }, details: null, cover: null } // too much for a look: it keeps the details from its name
  }
  if (!lib.get(hash)?.files?.[i]) return
  peekStats.files++
  learnText(hash, i, r)
  const type = r.cover && imageType(r.cover)
  const th = type ? await thumbnail(new Blob([r.cover], { type }), 320, 0.75) : null
  if (th) { peekStats.pictures++; lib.setThumb(hash, i, th, { cover: true }) }
}
function learnText (hash, i, { learn, details }) {
  lib.learn(hash, i, learn)
  if (!details) return
  RD.details.write(DETAILS.key(hash, i), { v: 1, at: Date.now(), ...details })
  kept.details.delete(key(hash, i))
}

// The background: every torrent in the library that still has something to read, best first. It
// connects the torrent itself and lets it go afterwards unless the user started using it meanwhile.
const peekQueue = createPeekQueue({
  concurrency: LIMITS.concurrencyInPage,
  enabled: peekOn,
  blocked: () => !!backgroundHold() || gateHere()?.why === 'choose' || (engine.mode !== 'bridge' && engine.held()), // never next to a film in the theater, nor while a stream is missing data, nor before the choice
  run: async hash => {
    if (engine.mode === 'webtorrent' && !engine.supported()) return
    // already live (opened, playing, saving): read it, but whoever connected it lets it go
    const ours = !S.live.has(hash)
    if (ours) peekWaiting.add(hash)
    let t = null
    try {
      t = await connect(hash, { bg: true })
      // the bridge said a stream plays (503): the torrent closes with `deferred`; read it later
      const closed = new Promise((resolve, reject) => t.once('close', () => reject(t.deferred ? deferred() : new ShortRead(1, 0))))
      closed.catch(() => {})
      await Promise.race([whenReady(t), closed, sleep(LIMITS.metadataMs).then(() => { throw new ShortRead(1, 0) })])
      if (await peekTorrent(t) === 'deferred') throw deferred()
    } finally {
      if (ours) peekWaiting.delete(hash)
      // read or not (no metadata in time), what the queue connected goes again unless someone uses it now
      if (t && (ours || peekRelease.delete(hash)) && !t.__wanted && !peekBusy(hash) && !peeking.has(hash) && S.live.get(hash) === t) { S.live.delete(hash); engine.destroy(t) }
    }
  }
})
let peekScan = null
function schedulePeekScan () {
  if (peekScan || !peekOn()) return
  peekScan = setTimeout(() => {
    peekScan = null
    peekQueue.setConcurrency(engine.mode === 'bridge' ? LIMITS.concurrencyBridge : LIMITS.concurrencyInPage)
    for (const e of lib.all()) if (!peekQueue.tried(e.h) && wantsPeek(e)) peekQueue.add(e.h, e.added || 0)
  }, 1500)
}
// Tiles still without a picture tell the queue they are on screen, so what the user is looking at goes first.
const peekSeen = 'IntersectionObserver' in window
  ? new IntersectionObserver(list => { for (const x of list) if (x.isIntersecting && x.target.dataset.ph) peekQueue.prefer(x.target.dataset.ph) })
  : null
function watchTiles () {
  if (!peekSeen) return
  peekSeen.disconnect()
  for (const el of view.querySelectorAll('[data-ph]')) peekSeen.observe(el)
}

/* ---- stream health (js/health.js decides; the bridge only counts, app.js only draws) ---- */
// on: the bridge checks (null: not known yet, false: off, too old, or no bridge); me: this connection, the last answer's.
// One observer: a mark that comes on screen asks for its hash, the last one to leave lets it go.
const HL = { cache: createHealthCache(), me: null, on: null, incoming: null, fromMotes: false, probing: null, seen: createSightings(), els: new Set(), sweepAt: 3000, rerun: null, ranAt: 0 }
// one bridge answer in: checked (an unreadable one is an error), this connection's facts kept, each torrent's cached
async function healthAsk (list, deep = false) {
  const j = checkFacts(await engine.health(list, deep), list)
  if (!j) throw new Error('unreadable answer')
  if (j.me) HL.me = j.me
  for (const [hh, facts] of Object.entries(j.t)) HL.cache.set(hh, facts)
  healthRerun() // every answer in (the queue's, a plugin's, a deep check) may change a search by health
  return j.t
}
const healthQueue = createHealthQueue({
  ask: async list => {
    try {
      return await healthAsk(list)
    } catch (e) {
      if (e.status === 403 || e.status === 404) { HL.on = false; repaintHealth() }
      throw e // the queue pauses (429, 403, the network) or lets the hashes go
    } finally { setTimeout(() => { for (const hh of list) paintHash(hh) }) } // what was not answered is no longer checking
  },
  got: hh => paintHash(hh)
})
function healthInfo (info) {
  HL.on = takesHealth(info) && info.health.on === true
  HL.incoming = typeof info?.settings?.incoming === 'boolean' ? info.settings.incoming : null
  HL.fromMotes = info?.settings?.fromMotes === true
  if (HL.on) healthQueue.resume()
}
function healthReset () { HL.on = null; HL.me = null; HL.incoming = null; HL.fromMotes = false }
// a search by health (`health:`, `sort:health`) is drawn again as scores arrive, at most once a second
function healthRerun () {
  if (HL.rerun) return
  if (!FL.find.open) return
  HL.rerun = setTimeout(() => {
    HL.rerun = null; HL.ranAt = Date.now()
    findSoon()
  }, waitBefore(HL.ranAt, Date.now()))
}
function healthProbe () {
  if (HL.on !== null || HL.probing || engine.mode !== 'bridge') return
  HL.probing = engine.bridgeInfo().then(info => { healthInfo(info); doorNews(info) }, () => { HL.on = false }).finally(() => { HL.probing = null; repaintHealth() })
}
const healthHere = () => engine.mode === 'bridge' && HL.on !== false
const healthEntry = hh => lib.get(hh) || merged().byHash?.get(hh) || null
const needOfEl = el => +el.dataset.need || needOfEntry(healthEntry(el.dataset.hh))
// mote.health.check (plugin-api.js decides who may ask about what; this only asks the bridge and fills the cache)
const healthForPlugins = {
  available: async () => {
    if (engine.mode !== 'bridge') return false
    if (HL.on === null) { healthProbe(); await HL.probing }
    return HL.on === true
  },
  check: async list => {
    // a pending answer is asked again at once: the plugin asks rarely (6 a minute) and has no queue polling for it
    const ask = list.filter(hh => { const e = HL.cache.get(hh); return wantsAsk(e) || e.facts.state === 'pending' })
    if (ask.length) {
      try {
        for (const hh of Object.keys(await healthAsk(ask))) paintHash(hh)
      } catch (e) {
        if (e.status === 403 || e.status === 404) { HL.on = false; repaintHealth(); throw Object.assign(new Error('off', { cause: e }), { unavailable: true }) }
        throw new Error(e.status === 429 ? 'the bridge was asked too often; try again in a minute' : 'the bridge did not answer', { cause: e })
      }
    }
    return { entries: Object.fromEntries(list.map(hh => [hh, HL.cache.get(hh)])) } // never this connection's facts
  }
}
// a library item's score now, or null (search, sort, the loader)
function healthScore (hh, need = needOfEntry(healthEntry(hh))) {
  if (!healthHere() || !isHash(hh)) return null
  return markView(HL.cache.get(hh), HL.me, need).n
}
const healthSeen = 'IntersectionObserver' in window
  ? new IntersectionObserver(list => {
    for (const x of list) {
      const el = x.target; const hh = el.dataset.hh
      const gone = !el.isConnected
      if (gone) { healthSeen.unobserve(el); HL.els.delete(el) } else el.dataset.was = '1' // seen on the page: may be swept once gone
      if (x.isIntersecting && !gone && !el.dataset.in) {
        el.dataset.in = '1'
        if (HL.seen.enter(hh) && HL.on !== false && wantsAsk(HL.cache.get(hh)) && healthQueue.want(hh)) paintHash(hh)
      } else if ((!x.isIntersecting || gone) && el.dataset.in) {
        delete el.dataset.in
        if (HL.seen.leave(hh)) { healthQueue.drop(hh); paintHash(hh) }
      }
    }
  }, { rootMargin: '120px 0px' })
  : null
function observeHealth (el) {
  if (!healthSeen) return
  // marks that left the page (never one of the render in progress, made detached: sweepMarks)
  const sw = sweepMarks(HL.els, HL.sweepAt)
  HL.sweepAt = sw.max
  for (const old of sw.drop) { healthSeen.unobserve(old); HL.els.delete(old); if (old.dataset.in && HL.seen.leave(old.dataset.hh)) healthQueue.drop(old.dataset.hh) }
  HL.els.add(el); healthSeen.observe(el)
}
const paintHash = hh => { for (const el of document.querySelectorAll(`[data-hh="${hh}"]`)) paintHealth(el) }
const repaintHealth = () => { for (const el of document.querySelectorAll('[data-hh]')) paintHealth(el) }
// an answer on screen goes stale with time alone (its 10 minutes): the marks are drawn again, nothing is asked
setInterval(() => { if (HL.els.size && document.visibilityState !== 'hidden') repaintHealth() }, 30e3)
function paintHealth (el) {
  if (el.classList.contains('hline')) return paintLine(el)
  if (!healthHere()) { el.replaceChildren(); el.className = 'hm off'; el.removeAttribute('role'); el.removeAttribute('aria-label'); return }
  const hh = el.dataset.hh
  const entry = HL.cache.get(hh)
  const v = markView(entry, HL.me, needOfEl(el), { checking: healthQueue.has(hh) })
  const num = el.dataset.num === '1'
  const share = num && el.dataset.share === '1' && v.n != null && entry.facts.n > 0 ? entry.facts.s : null
  const key = [v.g.state, v.g.bars, v.g.tone, v.shown, share].join()
  if (el.dataset.k === key) return
  el.dataset.k = key
  el.className = 'hm ' + v.g.state + (v.g.tone ? ' t-' + v.g.tone : '') + (v.g.bars === 0 ? ' none' : '')
  if (v.aria) { el.setAttribute('role', 'img'); el.setAttribute('aria-label', v.aria); el.removeAttribute('aria-hidden') } else { el.removeAttribute('role'); el.removeAttribute('aria-label'); el.setAttribute('aria-hidden', 'true') }
  el.title = v.g.title || ''
  el.replaceChildren(...[healthBars(v.g.bars ?? 0, v.g.bars === 0), num && v.shown != null && h('span', { class: 'hn', 'aria-hidden': 'true' }, String(v.shown)), share != null && h('span', { class: 'hsh', 'aria-hidden': 'true' }, share.toLocaleString('en-US') + ' sharing')].filter(Boolean))
}
// Four rising bars, 15 x 13: 3 px wide, 1 px apart, 1 px radius; lit ones take the mark's colour, the rest --line
// (a poor band's unlit ones a faint wash of its colour; style.css .hm)
const SVG_NS = 'http://www.w3.org/2000/svg'

/* ---- where an item came from (marks.js decides and draws) ---- */
// draw: what the first that asks in a turn works out, for all of that draw; rows: the search on screen has finds from a network
const MARKS = { draw: null, rows: false, named: '[]' }
function marks () {
  if (MARKS.draw) return MARKS.draw
  const screen = MARKS.rows && FL.find.open
  const on = NETWORKS_OFFERED && marking({ entries: lib.all(), fetched: [...(DL.snap?.items || []), ...(C.state?.torrents || [])], screen, netOf })
  MARKS.draw = markDraw({ on, netOf, facts: factsNamed(netList()) })
  queueMicrotask(() => { MARKS.draw = null })
  return MARKS.draw
}
function svgNode (tag, attrs, kids = []) {
  const el = document.createElementNS(SVG_NS, tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  el.append(...kids)
  return el
}
/** The marks of these torrents' items, or null: then nothing is added to the page. alone: the picture without its name. */
function srcOf (hashes, alone = false) {
  const list = marks().of(hashes)
  return list.length ? list.map(m => markNode(h, svgNode, m, { alone })) : null
}
const srcCell = hashes => { const s = srcOf(hashes); return s && h('span', { class: 'srccol' }, s) } // at the end of a row
const srcLine = hashes => { const s = srcOf(hashes); return s && h('p', { class: 'small srcline' }, s) } // on an item's page
function healthBars (lit, dash = false) {
  const svg = document.createElementNS(SVG_NS, 'svg')
  for (const [k, v] of Object.entries({ viewBox: '0 0 15 13', width: 15, height: 13, 'aria-hidden': 'true', focusable: 'false', class: 'hb' })) svg.setAttribute(k, v)
  for (let i = 0; i < 4; i++) {
    const r = document.createElementNS(SVG_NS, 'rect')
    for (const [k, v] of Object.entries({ x: i * 4, y: 9 - i * 3, width: 3, height: 4 + i * 3, rx: 1, class: i < lit ? 'on' : '' })) r.setAttribute(k, v)
    svg.append(r)
  }
  if (dash) { const d = document.createElementNS(SVG_NS, 'rect'); for (const [k, v] of Object.entries({ x: 0, y: 11, width: 15, height: 2, rx: 1, class: 'dash' })) d.setAttribute(k, v); svg.append(d) }
  return svg
}
/**
 * A glyph for a hash, or null where none is drawn: no bridge, the setting off, on disk, not in this library (an item
 * only another bridge holds is never asked about), unless a plugin row the page may check (asked: `badgesRow`).
 */
function healthMark (hh, { need = 0, num = false, share = false, onDisk = false, own = false, asked = false } = {}) {
  // a library item is checked whatever trackers it names: the bridge reads its private flag and asks nothing then
  if (!healthHere() || !checkable({ hash: hh, bridge: true, onDisk, own, inLib: lib.has(hh), asked, net: netOf(hh) })) return null
  healthProbe()
  const el = h('span', { class: 'hm', 'aria-hidden': 'true', data: { hh, ...(need ? { need: String(Math.round(need)) } : {}), ...(num ? { num: '1' } : {}), ...(share ? { share: '1' } : {}) } })
  paintHealth(el)
  observeHealth(el)
  return el
}
/** The item page's line: a button that opens why, or a quiet sentence when there is nothing to check. */
function healthLine (hh, { need = needOfEntry(healthEntry(hh)), local = false } = {}) {
  if (heldNet(hh)) return null // it plays from the bridge: no swarm to ask about
  if (netOf(hh)) return h('p', { class: 'hline quiet', data: { net: hh } }, notFetched(hh))
  if (!lineWanted(hh, lib.has(hh))) return null // never for an item only another bridge holds
  if (engine.mode === 'bridge') healthProbe()
  const data = { hh, need: String(Math.round(need)), ...(local ? { local: '1' } : {}) }
  const lv = lineOf(data)
  if (!lv.button) return h('p', { class: 'hline quiet', data }, lv.text)
  const el = h('button', { class: 'hline', type: 'button', data: { ...data, k: 'health' }, onclick: () => openWhy(hh, need) })
  paintLine(el)
  observeHealth(el)
  return el
}
// Why a torrent another Mote lists is not played from it (a bridge that says so: `/state` `fromMotes.why`), kept up by
// updateLive's tick. Empty and hidden otherwise.
function whyNotLine (hh, i = null) { // i: the one file it is about
  const el = h('p', { class: 'small whynot', data: { wn: hh, ...(i == null ? {} : { wi: String(i) }) }, hidden: true })
  paintWhyNot(el)
  return el
}
function paintWhyNot (el) {
  const hh = el.dataset.wn
  const w = engine.mode === 'bridge' ? whyNot(cacheTorrent(hh)?.fromMotes, listerOf(R.list, R.listings, hh), completeHere(cacheTorrent(hh), el.dataset.wi ? +el.dataset.wi : null)) : null
  const sig = JSON.stringify(w)
  if (el.dataset.sig === sig) return
  el.dataset.sig = sig; el.hidden = !w
  el.replaceChildren(...(w ? [w.text, w.act && ' ', w.act && h('button', { class: 'link', type: 'button', data: { k: 'wn', pad: 'no' }, onclick: () => whyNotAct(w.act.id, hh) }, w.act.label), ...(w.steps || []).map(stepLine)].filter(Boolean) : []))
}
async function whyNotAct (id, hh) {
  if (id === 'how') {
    const name = listerOf(R.list, R.listings, hh)
    const paired = R.list.some(x => x.via === 'nearby' && R.listings.get(x.id)?.torrents.some(t => t.infoHash === hh))
    confirmBox(LTEXT.howAsk, howSteps(name, { paired, mine: N.data?.name }).map(t => h('p', {}, stepLine(t))), [])
    return
  }
  if (id === 'on') try { BR.info = await engine.saveBridgeSettings({ fromMotes: true }); healthInfo(BR.info) } catch (e) { toast(e.message || 'not saved', 'bad') }
  if (id === 'again') await Promise.all(againOf(R.list, R.listings, R.status, hh, cacheTorrent(hh)?.fromMotes?.why).map(x => askListing(x.id)))
  await refreshCache(); paintWhyNots()
}
const paintWhyNots = () => { for (const el of view.querySelectorAll('[data-wn]')) paintWhyNot(el) }
setInterval(paintWhyNots, 1000)
const lineOf = d => lineView({ bridge: engine.mode === 'bridge', on: HL.on, local: d.local === '1', entry: HL.cache.get(d.hh), me: HL.me, need: +d.need, checking: healthQueue.has(d.hh) })
const glyphOf = v => h('span', { class: 'hm ' + v.g.state + (v.g.tone ? ' t-' + v.g.tone : '') + (v.g.bars === 0 ? ' none' : ''), 'aria-hidden': 'true' }, healthBars(v.g.bars ?? 0, v.g.bars === 0))
function paintLine (el) {
  const d = el.dataset
  const lv = lineOf(d)
  if (lv.button !== (el.tagName === 'BUTTON')) { swapLine(el, healthLine(d.hh, { need: +d.need, local: d.local === '1' })); return }
  if (!lv.button) { if (el.textContent !== lv.text) el.textContent = lv.text; return }
  const v = markView(HL.cache.get(d.hh), HL.me, +d.need, { checking: healthQueue.has(d.hh) })
  const key = [lv.num, lv.band, ...lv.rest, v.g.state, v.g.tone].join('|')
  if (d.key === key) return
  d.key = key
  el.classList.toggle('stale', v.g.state === 'stale')
  el.setAttribute('aria-label', [lv.num != null ? `stream health ${lv.num} of 100` : 'stream health', lv.band, ...lv.rest].filter(Boolean).join(', ') + '. Why')
  el.replaceChildren(...[
    h('span', { class: 'hl1' }, glyphOf(v), h('span', { class: 'hk' }, 'stream health'), lv.num != null && h('span', { class: 'hnum' }, String(lv.num)), lv.band && h('span', { class: 'hband' }, lv.band)),
    lv.rest.length > 0 && h('span', { class: 'hl2' }, lv.rest.map(r => h('span', {}, r)))].filter(Boolean))
}
// The why-sheet: each reason a sentence, the facts behind the number, and "check again" (also asks the DHT)
function openWhy (hh, need) {
  const body = h('div', { class: 'whysheet' })
  const when = h('span', { class: 'small' })
  const again = h('button', { class: 'btn sm', type: 'button', data: { k: 'health-again' } }, 'check again')
  const draw = () => {
    const entry = HL.cache.get(hh)
    // your other Motes lend only public torrents, and only with this bridge's fromMotes on: from listings already held
    const mote = HL.fromMotes && entry?.facts?.state !== 'private' ? lenderOf(R.list, R.listings, hh) : null
    const w = whyView(entry, HL.me, need, { incomingOn: HL.incoming, mote })
    const v = markView(entry, HL.me, need)
    body.replaceChildren(...[
      h('p', { class: 'whead' }, glyphOf(v),
        w.num != null ? [h('span', { class: 'hnum' }, String(w.num)), h('span', { class: 'hband' }, w.band)] : h('span', { class: 'hband' }, w.head)),
      w.sentences.length > 0 && h('ul', { class: 'whys' }, w.sentences.map(t => h('li', {}, t))),
      h('dl', { class: 'wfacts' }, w.rows.map(([k, val]) => h('div', {}, h('dt', {}, k), h('dd', {}, val)))),
      w.incoming && h('p', { class: 'small wlink' }, 'Peers that cannot be reached from here may reach this computer with ',
        fieldLink('incoming', 'incoming connections', { k: 'health-incoming', before: close }), '.')].filter(Boolean))
    when.textContent = entry ? 'checked ' + ageWords(checkedSecs(entry)) : ''
  }
  again.addEventListener('click', async () => {
    again.disabled = true; again.textContent = 'checking…'
    try {
      await healthAsk([hh], true)
      paintHash(hh)
    } catch (e) {
      toast(e.status === 429 ? 'Checked too often. Try again in a minute.' : e.status === 403 ? 'Stream health is off in the bridge’s settings.' : 'Could not check: ' + (e.message || 'the bridge did not answer'), 'bad')
      if (e.status === 403) { HL.on = false; repaintHealth() }
    }
    again.disabled = false; again.textContent = 'check again'
    draw()
  })
  const close = modal(h('h3', {}, 'stream health'), body,
    h('div', { class: 'foot' }, when, h('span', { class: 'acts' }, h('button', { class: 'btn sm sec', type: 'button', onclick: () => close() }, 'close'), again)))
  draw()
}

const sleep = ms => new Promise(r => setTimeout(r, ms))
const dirOf = p => p.slice(0, Math.max(0, p.lastIndexOf('/')))

// The file the dock starts playing: its tags are at the front of what is being streamed anyway, so the
// read has its own cap and neither counts against nor is refused by the background's visit budget.
async function applyTags (t, i) {
  try { await peekFile(t, i, metered(fileReader(t.files[i], LIMITS.readMs), { length: t.files[i].length }, { meter: meter(LIMITS.torrentBytes, 'torrent') })) } catch { /* tags are optional */ }
}

/* ------------------------------------------------------------------- routing */

let lastRoute = null
async function route () {
  holdLink()
  const link = held; held = null
  if (link?.kind !== 'bridge') await drawRoute() // handlePairing draws once it is decided, and only where nothing is drawn yet
  if (link) await openLink(link)
}
// Each link has its own dialog or page; none is ever a search.
async function openLink ({ kind, value }) {
  switch (kind) {
    case 'connect': return askLinked({ connect: value })
    case 'join': return askLinked({ join: value })
    case 'remote': return remoteAble(window) ? remoteWith({ pair: value }) : toast(PAD_TEXT.insecure, 'bad')
    case 'bridge': return handlePairing(value)
    case 'share': {
      // a network's own link opens its card over the page that is there: its names stay out of the address and the history
      const own = value.startsWith('#l=') && netFromHash(value.slice(3))
      if (own) return NETCARD.open(own)
      location.hash = value; return
    }
    default: toast(BAD_LINK, 'bad')
  }
}
async function drawRoute () {
  // an old form (#/plugins, #/bridges, #/on/<id>…) opens the same view under its new address; replaceState
  // fires no second hashchange
  const canon = canonicalHash(location.hash)
  if (canon) history.replaceState(history.state, '', location.pathname + location.search + canon)
  const { layer, draw } = RM.at.visit(location.hash)
  if (layer === 'open') openRemote(); else if (layer === 'close') shutRemote()
  if (!draw) return
  const over = RD.at.visit(RM.at.under(location.hash))
  if (RD.at.open()) openReader(parseRoute(location.hash)); else if (over.layer === 'close') shutReader()
  if (!RD.at.open() && FL.book) { const was = FL.book; FL.book = null; if (!over.draw) LAYERS.settled(() => openFind({ was })) } // the book was opened from the search
  if (!over.draw) return
  const at = pageHash()
  const r = pageRoute()
  SRC.seen = lib.revision() // a new screen shows what quiet saves changed (cat)
  // the entry animation plays once per navigation, not on every re-render of the same view
  if (at !== lastRoute) {
    leaveFind(at)
    PT.arrived = true
    closeChoice(false)
    if (PL.panel?.at === 'item') closePanel() // it is about the page that was left; one over a video goes with the video
    lastRoute = at
    view.classList.remove('enter'); void view.offsetWidth; view.classList.add('enter')
    clearTimeout(route.t); route.t = setTimeout(() => view.classList.remove('enter'), 400)
  }
  if (r.view !== 'torrent') S.shelf = null // only the torrent opened from a shelf leads back to it
  try {
    switch (r.view) {
      case 'share': return await handleShare(r.value, r.v)
      case 'netlink': return showNetLink(r.value)
      case 'magnet': return await openMagnet(r.uri)
      case 'torrent': return showTorrent(r.hash, r.idx)
      case 'search': return await landSearch(r)
      case 'plugins': return showPlugins()
      case 'bridge': case 'network': return showBridge()
      case 'mote': return showMote()
      case 'bridges': return showBridges()
      case 'on': return showRemote()
      case 'apps': return showApps()
      case 'backup': return showBackup()
      case 'playback': return showPlayback()
      case 'reading': return showReading()
      case 'plugin': return await showPluginTab(r)
      default: return showSection(r)
    }
  } catch (err) { toast(err.message || String(err), 'bad') }
}

// A pairing link (pairlink.js). The page under it stays; drawn here only when the page began with the link.
async function handlePairing (str) {
  const [port, token] = str.split('.')
  if (HOST) toast(HOST_TEXT.noPairing); else await LINKS.open({ port, token })
  if (lastRoute === null) await drawRoute()
}

function renderMode () {
  if (engine.mode === 'bridge') { doorDone(); setTimeout(noteLook) } else { hideNote(); NOTE.asked = null }
  drawGate()
  header({ bridge: engine.mode === 'bridge', looking: LOOK.on && !inPage(), info: BR.info })
}
$('#mode').onclick = () => { const m = bridgeMark(HEAD); if (m.guide) bridgeHelp(); else location.hash = m.href }
const BRIDGE_ABOUT = 'The bridge is a small local program that finds BitTorrent peers through trackers and the DHT and connects to them over TCP, for this page. What it fetches is cached on disk, up to a limit (20 GB by default), so playing again needs no peers; files you keep stay in Downloads/Mote. Run it with --no-cache to delete everything on exit.'
const BRIDGE_INTRO = 'A browser can only reach WebRTC peers. ' + BRIDGE_ABOUT
// A link into the documentation (docs/). A new tab, so playback and the page's state stay; never a remote's
// target, since it leaves the app.
// k: a focus key, needed where two links on a screen that redraws itself lead to one address (focusKeyOf)
const docsLink = (text, page, anchor, k) => h('a', { class: 'link', href: docsHref(page, anchor), target: '_blank', rel: 'noopener', data: { pad: 'no', ...(k && { k }) } }, text)
// Beside every sentence that a VPN may block devices at home: where its setting is, app by app.
const vpnHelp = () => docsLink('how to allow them', 'vpn', undefined, 'vpn-help')

// The build for one system: install steps, the download, and every other build because the
// user-agent guess can be wrong. repick: { pick(id): switches, got: its download has just been started (guideFor) }.
function bridgeGuide (id, { pick, got }) {
  const b = BUILDS[id]
  const out = []
  if (b) {
    out.push(h('p', { class: 'for', tabindex: '-1' }, 'For ', h('strong', {}, b.label), ' · ', h('span', { class: 'mono' }, b.file)))
    const { said, download, steps } = guideFor(id, got)
    out.push(h('p', { class: 'dl' }, said && said + ' ',
      h('a', { class: download.button ? 'btn sm' : 'link', href: downloadUrl(id), download: '' }, download.button && icon('download'), download.text)))
    out.push(h('ol', { class: 'steps' }, ...steps.map(s => h('li', {}, s.text, s.code ? codeBlock(s.code) : null))))
    for (const n of b.notes) out.push(h('p', { class: 'note' }, n))
  }
  const others = Object.keys(BUILDS).filter(k => k !== id)
  out.push(h('p', { class: 'others' }, b ? 'Other systems: ' : 'Choose your system: ',
    ...others.flatMap((k, i) => [i ? ' · ' : '', h('button', { class: 'link', type: 'button', onclick: () => pick(k) }, BUILDS[k].label)])))
  const ext = (href, text) => h('a', { class: 'link', href, target: '_blank', rel: 'noopener' }, text)
  out.push(h('p', { class: 'others src' }, FRONT_TEXT.open + '. On GitHub: ', ext(SOURCE.bridge, 'bridge source'), ' · ', ext(SOURCE.repo, 'whole project'), ' · ', ext(SOURCE.releases, 'release files and checksums')))
  return h('div', { class: 'guide' }, out)
}

// Offers the bridge build for this device (guessed from the user agent) in a dialog.
async function bridgeHelp (pick, got = false) {
  const opener = document.activeElement
  const id = typeof pick === 'string' ? pick : await currentPlatform()
  const repick = { got, pick: k => { close(); opener?.focus?.(); bridgeHelp(k) } }
  const body = id === 'ios'
    ? [h('p', {}, 'iPhone and iPad cannot run the bridge: iOS does not let a web page reach a local program. This page still works here with WebRTC peers, or you can run the bridge on a computer and open its LAN link on this device.'), bridgeGuide(null, repick)]
    : [bridgeGuide(id, repick)]
  const close = modal(h('h3', {}, 'Bridge'), h('p', {}, BRIDGE_INTRO), ...body,
    h('p', { class: 'hint' }, id !== 'ios' && [words(FRONT_TEXT.corner), ' '], frontDoc(FRONT_TEXT.bridgeHow)),
    doorBox(),
    ['ios', 'android'].includes(id) && h('p', { class: 'hint' }, FRONT_TEXT.remote.before, frontDoc(FRONT_TEXT.remote.link), FRONT_TEXT.remote.after),
    h('div', { class: 'foot' }, h('span', {}, 'Access is limited to this page by a token kept for this install; new pairing under bridge changes it.'),
      h('span', { class: 'acts' }, h('button', { class: 'btn sm sec', onclick: () => close() }, 'Close'))))
}

// Which bridge notice a view gets: onboard.js decides, this only gathers the facts.
let platform = null // currentPlatform(), read once at boot
// Install offer state (see "installed app" near the end); homeView reads it during boot.
const INST = { prompt: null, installed: false, dismissed: false }
const standalone = () => !!HOST || matchMedia('(display-mode: standalone)').matches || navigator.standalone === true
function installState () {
  return installOffer({ prompt: !!INST.prompt, standalone: standalone(), installed: INST.installed, dismissed: INST.dismissed, platform })
}
const noticeFor = view => bridgeNotice({
  app: !!HOST,
  bridge: engine.mode === 'bridge', looking: LOOK.on, platform, view, declined: !!lib.pref(PREF), webrtc: engine.supported(), empty: view === 'home' && nothingHere()
})

// The bridge is there. Torrents opened before it answered are WebRTC-only objects: drop them so the views re-open
// them through the bridge. One that is playing right now is left alone; a player that still waits for its torrent's
// file list, or for the torrent itself, is opened again. -> those players
function moveOver () {
  const again = [tv, S.opening].filter(x => x && !underWay([x], S.live))
  for (const [hash, t] of [...S.live]) {
    if ((t.ready && [tv, S.opening].some(x => x?.hash === hash)) || S.play?.hash === hash || S.saving.has(hash)) continue
    S.live.delete(hash)
    if (handedHere.has(hash)) continue // the browser's download manager may still read it from this page
    t.__moved = true // to the bridge: whoever waits on this one has nothing to report
    try { t.destroy({ destroyStore: true }) } catch { /* already gone */ }
  }
  for (const x of again) openAgain(x)
  return again
}
// x: the theater (tv) or S.opening, whose torrent has to be opened anew. What was paused meanwhile stays so.
function openAgain (x) {
  const paused = x === tv && x.phase === 'start' && !x.wantPlay
  openFile(x.hash, x.idx, x.order)
  if (paused) { if (tv) tv.wantPlay = false } else if (x.held) DO.hold(S, true)
  if (S.opening?.held) renderDock()
  updateViewing()
}

// Probe for the bridge again: after "I've started it", or when another tab of this page paired. said(): what to tell instead of "connected".
let rechecking = null
function recheckBridge (ms, may, said = () => toast(recheckMessage(true))) {
  if (rechecking && (may || !rechecking.quiet)) return rechecking // one that was asked for takes the place of a quiet look
  const mine = engine.init(ms, may).then(found => {
    if (rechecking === mine) rechecking = null
    if (!found) return false
    const again = moveOver()
    renderMode()
    healthReset(); NW.list = undefined; NW.asking = null; NETS.reset(); FIND.reset(); PROXIES.reset(); resetNets() // another bridge, or this one again: ask what it checks
    said()
    linkAfterBridge()
    // drawn again with the bridge, but never over what was begun meanwhile (route would start an open video anew)
    const at = location.hash
    soon(refreshCache()).then(() => soon(loadRemotes())).then(() => whenFree(again.length ? () => !typing() && $('#modal').hidden : may ?? (() => !tv), () => location.hash === at)).then(ok => { if (ok && !(again.length && pageRoute().idx != null)) route() })
    return true
  }, () => { if (rechecking === mine) rechecking = null; return false })
  mine.quiet = !!may
  rechecking = mine
  return mine
}
// A paired bridge that was busy or starting when this page opened: looked for until it is there (bridge-wait.js), and
// used from then on. Never while something plays, downloads or is being typed here: a switch lets go of the in-page torrents.
const inPage = () => !!(S.play || S.saving.size || S.dl.size) || underWay([tv, S.video, S.opening], S.live)
const typing = () => { const a = document.activeElement; return !!a?.matches?.('input:not([type=checkbox]):not([type=radio]), textarea') && a.value !== '' }
let joinWaits = null // { l, el }: a scanned link ({ connect } or { join }) whose dialog waits for the bridge. The search goes on under it.
const joinHere = () => joinWaits?.el.isConnected ? joinWaits.l : null
const LINK_MS = 10 * 60e3 // as long as a code works
let linkKept = null // { l, until }: its dialog led on to the bridge's setup. Only in memory.
const keepLink = l => { linkKept = { l, until: Date.now() + LINK_MS } }
function linkAfterBridge () {
  const l = joinHere(); const from = l && joinWaits.el.closest('.dlg'); const kept = linkKept
  joinWaits = linkKept = null
  if (l) askLinked(l, { from, waits: true }); else if (kept && Date.now() < kept.until) tellLink(kept.l)
}
// A link's question never takes the place of a dialog: it is said, and "look" brings it up (connect.js askNow).
const linksTold = new Map()
function tellLink (l) {
  const key = JSON.stringify(l)
  if (linksTold.get(key)?.isConnected) return
  const gone = () => linksTold.delete(key)
  const t = toast(CTEXT.opens(l.connect ? l.connect.name : `${l.join.ip}:${l.join.port}`), '', { label: 'look', stay: true, closed: gone, run: () => { gone(); askLinked(l, { from: $('#modal').firstElementChild }) } })
  linksTold.set(key, t)
  setTimeout(() => { if (linksTold.get(key) === t) { gone(); t.remove() } }, LINK_MS)
}
// -> may it come up now? If not, it was said.
function linkMay (l, { from = null, waits = false } = {}) {
  const may = askNow({ now: $('#modal').firstElementChild, from, waits })
  if (may === 'tell') tellLink(l)
  return may === 'ask'
}
function askLinked (l, how) {
  if (l.connect) return askConnectLink(l.connect, how)
  if (linkMay(l, how)) askJoin(l.join)
}
const mayUse = () => mayLook({ busy: inPage(), typing: typing(), dialog: !$('#modal').hidden, waits: !!joinHere() })
let refusesUs = false // the last look found a bridge that answers only Mote's old address
const lookText = () => LINKS.waits() && !inPage() ? LINK_TEXT.both : lookWords({ waited: LOOK.waited(), held: inPage(), refused: refusesUs ? refusedWords(platform) : '', silent: HOST ? HOST_TEXT.silent : '' })
const LOOK = createLooker({
  paired: engine.paired,
  connected: () => engine.mode === 'bridge',
  blocked: () => document.hidden || !mayUse(),
  look: async () => { const found = await recheckBridge(LOOK_MS, mayUse); refusesUs = !found && await engine.refuses(); return found },
  changed: () => { if (engine.mode !== 'bridge' && ($('#mode').textContent === LOOK_TEXT.pill) !== (LOOK.on && !inPage())) renderMode(); for (const el of document.querySelectorAll('.looking')) setText(el, lookText()) }
})
// A pairing link waits here until it is decided (pairlink.js), beside the search for the bridge this browser had
const LINK_KEY = 'mote:link' // sessionStorage: this tab's, over a reload
let linkHeld = null
const LINKS = linkKeeper({
  saved: () => { const saved = engine.savedPairing(); return D.trying && samePairing(D.trying.wrote, saved) ? D.trying.was : saved }, // what the door's button only tries is not yet this browser's
  touch: engine.inTouch,
  answers: engine.answers,
  doubt: async link => { const proof = PROOF.read(); return proof !== null && !await fitsProof(link.token, proof) },
  kept: () => { try { return JSON.parse(sessionStorage.getItem(LINK_KEY)) } catch { return null } },
  keep: link => { linkHeld?.remove(); linkHeld = null; try { if (link) sessionStorage.setItem(LINK_KEY, JSON.stringify(link)); else sessionStorage.removeItem(LINK_KEY) } catch { /* then only until a reload */ } },
  blocked: () => document.hidden || !mayUse(),
  free: asked => mayUse() && (!asked || $('#modal').hidden),
  ask: askLink,
  take: takeLink,
  save: saveLink,
  say: (what, link) => {
    if (what === 'held') { linkHeld = toast(LINK_TEXT.held, '', { stay: true }); return } // until the link is decided
    toast(LINK_TEXT[what], 'bad')
    engine.refuses(link).then(yes => { if (yes) toast(refusedWords(platform), 'bad') })
  }
})
async function askLink (link, gone, signal) {
  if (lastRoute === null) await drawRoute()
  const q = linkQuestion(gone, overLan(location))
  return new Promise(resolve => {
    let yes = false
    const close = confirmBox(q.title, [h('p', {}, q.body)], [{ label: LINK_TEXT.connect, padNo: true, later: 500, run: () => { yes = true } }], LINK_TEXT.stay)
    signal.addEventListener('abort', close)
    $('#modal').firstElementChild.addEventListener('closed', () => {
      signal.removeEventListener('abort', close) // it would close the dialog that took its place
      queueMicrotask(() => resolve(yes || ($('#modal').hidden ? false : null))) // null: there is one
    })
  })
}
// Puts back what was there before, only over what was written here
const putBack = (wrote, was) => { const may = mayRestore({ wrote, saved: engine.savedPairing() }); if (may) engine.restorePairing(was); return may }
async function takeLink ({ port, token }, was) {
  if (rechecking && !rechecking.quiet) { await rechecking; return null } // it is looked at afresh after that
  const wrote = { port, token }
  try { engine.pair(port, token) } catch (e) { toast(e.message, 'bad'); return false }
  doorDone(token) // the link counts, whatever the button or a new pairing still waits for
  // the sync starts anew with that bridge: a session with another one would only read from it
  if (await recheckBridge(5000) && engine.liveToken() === token) { sync.disconnect(); return true }
  D.linked = null
  putBack(wrote, was); LOOK.start()
  return false
}
// Nothing to lose, or the pairing it has: saved at once, and looked for until it is there
async function saveLink ({ port, token }) {
  if (engine.inTouch()) { doorDone(token); return toast('Bridge connected') }
  if (rechecking && !rechecking.quiet) { await rechecking; return LINKS.open({ port, token }) } // this browser may have a pairing by now
  const first = !engine.savedPairing()
  try { engine.pair(port, token) } catch (e) { return toast(e.message, 'bad') }
  if (first) UC.paired = true
  doorDone(token)
  if (!await recheckBridge()) toast('The bridge has not answered yet. Check that it is running; Mote keeps looking.', 'bad')
  LOOK.start()
}
addEventListener('visibilitychange', () => { if (!document.hidden) { LOOK.wake(); LINKS.wake() } })
addEventListener('online', () => { LOOK.wake(); LINKS.wake() })
// The words where a view has no bridge: this page is looking for it, or (never paired) what the view says itself.
const setupLink = (text = 'get the bridge') => !HOST && h('button', { class: 'link', type: 'button', onclick: () => bridgeHelp() }, text) // never inside the app
const noBridge = (...said) => h('p', { class: 'quietline' }, ...(LOOK.on || HOST ? [h('span', { class: 'looking', role: 'status' }, lookText())] : said), ' ',
  setupLink(LOOK.on ? 'bridge setup' : undefined))
// The bridge opens its pairing link in a new tab; that tab saves the pairing and this one hears it.
addEventListener('storage', e => { if (e.key === PAIRING_KEY && e.newValue && engine.mode !== 'bridge') recheckBridge().then(() => LOOK.start()) })
// A tab whose pairing is over because another tab undid it or made a new one says so. It never reloads by itself: a download,
// a text or a phone's control may hang on it.
const OVER = { live: null, how: null, el: null } // the token it was said for, what was said, the message
engine.hearOver(async over => {
  const live = engine.liveToken(); const part = overPart(over?.how)
  if (!part || !await strayTab({ live, over: over.sum }) || engine.liveToken() !== live) return
  if (OVER.live === live && [over.how, 'renewed'].includes(OVER.how)) return
  dropOver()
  const el = toast(part.text, '', { stay: true, ...(part.reload && { label: DOOR_TEXT.reload, run: () => location.reload() }) })
  el.classList.add('over') // style.css: not over a film
  Object.assign(OVER, { live, how: over.how, el })
})
function dropOver () { OVER.el?.remove(); Object.assign(OVER, { live: null, how: null, el: null }) }
const sayOver = async (token, how) => { if (token) try { engine.sayOver(await tokenSum(token), how) } catch { /* no sums here (plain http): the other tabs hear nothing */ } }

// "I've started it": looks for the bridge again, and says so beside the button when there is none.
function startedButton () {
  const msg = h('span', { class: 'small', role: 'status' })
  const again = h('button', {
    class: 'link',
    type: 'button',
    data: { pad: 'target', k: 'front-again' },
    onclick: async () => {
      again.disabled = true; msg.textContent = 'Looking for the bridge…'
      const found = await recheckBridge()
      if (!found && document.contains(again)) { again.disabled = false; msg.textContent = recheckMessage(false); if ([document.body, view].includes(document.activeElement)) again.focus() }
    }
  }, FRONT_TEXT.started)
  return { again, msg }
}

/* the door (door.js): a page without its bridge asks the one on this computer for its pairing. On a press only; by itself
   once more after the browser's own question, and after a new pairing made here. data-pad="no": never a remote's press. */

// old: the token that a new pairing made here has ended, until the other tabs heard of the new one; undo: the message that offers it
const PROOF = proofStore(localStorage)
const D = { state: '', answer: null, perm: null, permission: null, run: 0, cancel: null, old: null, undo: null, linked: null, trying: null }
const thisPage = () => ({ origin: location.origin, top: window.top === window, app: !!HOST, lan: overLan(location) })
const doorOffered = () => engine.mode !== 'bridge' && (offersDoor({ ...thisPage(), platform }) || (D.state !== '' && mayAsk(thisPage())))
const doorPermission = () => (D.perm ||= readPermission(d => navigator.permissions.query(d)).then(p => { D.permission = p; p.onchange(() => { if (D.state === 'denied' && p.state !== 'denied') D.state = ''; drawDoor() }); return p }))
const doorGet = (url, o) => fetch(url, o)
function doorBox () {
  if (!doorOffered()) return null
  const el = h('div', { class: 'doorpart', data: { pad: 'no' } },
    h('button', { class: 'btn sec', type: 'button', data: { k: 'door-go' }, onclick: () => { if (D.state === 'ask') takeDoor(D.answer); else askDoorHere() } }),
    h('p', { class: 'small', role: 'status' }))
  fillDoor(el)
  if (!D.permission) doorPermission().then(drawDoor)
  return el
}
function fillDoor (el) {
  const m = doorPart(D.state, D.permission ? D.permission.state : undefined)
  const [b, p] = el.children
  el.hidden = !doorOffered(); b.hidden = !m.button
  if (m.button) setText(b, DOOR_TEXT[m.button])
  if (m.busy) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled')
  setText(p, m.text); p.hidden = !m.text
}
function drawDoor () { for (const el of document.querySelectorAll('.doorpart')) fillDoor(el) }
function sayDoor (state, answer = null) { D.state = state; D.answer = answer; drawDoor() }
// The page has its bridge, or (linked: its token) a pairing by link: whatever still runs ends without writing anything
function doorDone (linked = null) {
  D.run++; D.cancel?.(); D.cancel = null
  if (linked) { D.undo?.remove(); D.undo = null; D.old = null; D.linked = linked }
  if (D.linked && D.linked === engine.liveToken()) { D.linked = null; PROOF.drop() } // only the link's own bridge: a tab still on the old pairing comes by too
  if (linked || engine.liveToken() !== OVER.live) dropOver()
  if (D.state) sayDoor('')
}
// This run is the last one begun, and the page still has no bridge
const doorRun = () => { D.cancel?.(); D.cancel = null; const run = ++D.run; return () => run === D.run && engine.mode !== 'bridge' }

async function askDoorHere () {
  if (['looking', 'back', 'slow'].includes(D.state) || !doorOffered()) return
  const mine = doorRun()
  sayDoor('looking')
  const got = async r => {
    const { take, state, answer } = await afterPress({ r, saved: engine.savedPairing, proof: PROOF.read() })
    if (!mine()) return
    if (take) takeDoor(answer); else sayDoor(state, answer)
  }
  const { result, cancel } = await pressDoor({ get: doorGet, permission: await doorPermission(), get proof () { return PROOF.read() } }, got)
  if (!mine()) return cancel()
  D.cancel = cancel
  got(result)
}
// The pairing this browser had is kept until the page is closed: undo puts it back. mended: it asked for this pairing itself. -> connected with it
async function takeDoor (answer, mended = false) {
  const was = engine.savedPairing()
  const mine = doorRun()
  const run = D.run
  sayDoor('looking')
  if (rechecking && !rechecking.quiet) await rechecking
  // looked at again right before it is written: another tab may have made a new pairing since the answer came
  const { take } = await afterPress({ r: { state: 'found', answer }, saved: () => null, proof: was?.token === answer.token ? null : PROOF.read() })
  if (!mine()) return false
  if (!samePairing(was, engine.savedPairing())) { sayDoor(''); return false } // a link opened in another tab meanwhile
  if (!take) { sayDoor('other'); return false }
  const wrote = { port: String(answer.port), token: answer.token }
  const heldBefore = engine.held() // undo leaves what the bridge before held back
  engine.pair(wrote.port, wrote.token)
  D.trying = { wrote, was }
  const found = await recheckBridge(5000, undefined, mended || was?.token === answer.token ? undefined : () => { D.undo = toast(DOOR_TEXT.connected, '', { label: DOOR_TEXT.undo, stay: true, run: async () => { if (putBack(wrote, was)) { if (heldBefore) engine.keepGate(); await sayOver(wrote.token, 'undone'); location.reload() } else toast(DOOR_TEXT.notUndone) } }) })
  D.trying = null
  if (found && engine.liveToken() === wrote.token) {
    if (await PROOF.connected(wrote.token)) { sayOver(D.old, 'renewed'); D.old = null }
    if (!was && !mended) UC.paired = true
    return true
  }
  if (found || run !== D.run) return false
  putBack(wrote, was)
  if (mine()) sayDoor('none')
  return false
}
// After a new pairing made here, with the door open: the bridge opens no link, this page finds it again.
async function comeBackIn (proof) {
  const old = D.old
  const run = doorRun()
  const mine = () => run() && !engine.savedPairing() // a link opened meanwhile, here or in another tab, counts
  const r = await awaitNew({ proof, get: doorGet, permission: await doorPermission(), slow: () => { if (mine()) sayDoor('slow') }, going: mine })
  if (mine()) {
    if (r.state === 'take') { if (await takeDoor(r.answer, true)) return } else sayDoor(r.state === 'none' ? 'late' : r.state)
  }
  sayOver(old, 'ended')
}

// The notice: once per bridge, that browsers here connect by themselves. Only after it was really on the screen is the
// bridge told, and only then does its door open. It stays until somebody answers it, also over a reload (noteStore).
// news: every GET /bridge this page makes; noteLook makes one for each connection, so an empty library has it too.
const NOTE = { token: null, watch: null, size: null, asked: null, done: null, store: noteStore(localStorage) } // done: answered here
const noteBox = $('#door-note')
const noteStands = () => noticeStands({ noted: NOTE.token, live: engine.liveToken(), saved: engine.savedPairing()?.token })
function noteLook () {
  const token = engine.liveToken()
  const p = thisPage()
  if (!token || token === NOTE.asked || engine.mode !== 'bridge' || !p.top || p.app || p.lan) return
  NOTE.asked = token
  if (HL.on === null) healthProbe(); else engine.bridgeInfo().then(doorNews, () => {})
}
async function doorNews (info) {
  const token = engine.liveToken()
  if (!noteBox.hidden) {
    const is = noticeNews(info, { noted: NOTE.token, live: token })
    if (is === 'stay') return
    if (is === 'over') NOTE.store.drop()
    hideNote()
  }
  const owed = !!token && await NOTE.store.owed(token)
  if (!token || token !== engine.liveToken() || !noteBox.hidden || token === NOTE.done || !noticeDue(info, thisPage(), owed)) return
  NOTE.token = token
  if (!owed) NOTE.store.keep(token)
  if (owed) noteBox.removeAttribute('role'); else noteBox.setAttribute('role', 'status') // read out when it is new, not at each load
  noteBox.replaceChildren(h('div', { class: 'in' },
    h('div', { class: 'say' }, h('b', {}, DOOR_TEXT.noticeHead), h('p', {}, DOOR_TEXT.notice, ' ', docsLink('more', 'bridge', 'browsers-that-connect-by-themselves'))),
    h('div', { class: 'acts' },
      h('button', { class: 'btn', type: 'button', data: { k: 'door-ok' }, onclick: () => { NOTE.watch?.close(); noteDone() } }, DOOR_TEXT.ok),
      h('button', { class: 'btn sec', type: 'button', data: { k: 'door-off' }, onclick: ev => refuseDoor(ev.currentTarget) }, DOOR_TEXT.off))))
  noteBox.hidden = false
  headSize()
  if (info.door.told === true) return // the bridge knows: only the answer is missing
  NOTE.watch = watchNotice({
    shows: () => inSight({ hidden: document.hidden, stands: noteStands(), box: noteBox.getBoundingClientRect(), width: innerWidth, height: innerHeight, at: (x, y) => noteBox.contains(document.elementFromPoint(x, y)) }),
    tell: () => tellSeen(token)
  })
}
function hideNote () {
  NOTE.watch?.stop(); NOTE.watch = null; NOTE.token = null
  const held = noteBox.contains(document.activeElement)
  noteBox.hidden = true; noteBox.replaceChildren()
  NOTE.size?.disconnect(); document.documentElement.style.removeProperty('--head-h')
  if (held) view.focus({ preventScroll: true })
}
// The keyboard's focus lands below the taller head (style.css)
function headSize () {
  NOTE.size ||= new ResizeObserver(() => { if (!noteBox.hidden || !gateBox.hidden) document.documentElement.style.setProperty('--head-h', $('header.top').offsetHeight + 8 + 'px') })
  NOTE.size.observe($('header.top'))
}
// The bridge is away and held torrents to a VPN or a proxy, or stopped them (gate.js): this browser starts none itself, and
// says so. Also beside a bridge from before that setting, where nothing else would say why plugins get no answer.
const gateBox = $('#gate-note')
function drawGateNote () {
  const remind = PT.remind ? reminderOf({ gate: gateHere(), byHand: true, playing: !theater.hidden }) : null // not while a film is open
  const show = heldNote({ held: engine.held(), bridge: engine.mode === 'bridge', older: engine.knowsNoGate(), unset: engine.neverSet() }) || (remind ? 'advice' : null)
  const stop = show === 'unset' && gateRow('stop')?.acts
  const is = show && show + (stop?.length ? ' stop' : '')
  if (show) headSize()
  if ((gateBox.dataset.is || null) === is) return
  if (is) gateBox.dataset.is = is; else delete gateBox.dataset.is
  if (show === 'advice') keepReminded()
  const inIt = gateBox.contains(document.activeElement)
  gateBox.hidden = !show
  const msg = h('p', {}) // the box itself is what is read out
  gateBox.replaceChildren(...(show === 'advice'
    ? [h('div', { class: 'in' }, h('div', { class: 'say' }, h('p', {}, remindWords(remind).text)), h('div', { class: 'acts' }, gateButtons(remindWords(remind).acts, 'advice')))]
    : show
    ? [h('div', { class: 'in' },
        h('div', { class: 'say' }, h('p', {}, show === 'away' ? GATE_TEXT.silent : GATE_TEXT[show]), msg),
        h('div', { class: 'acts' },
          show === 'older' ? h('a', { class: 'btn', href: href.bridge(), data: { k: 'gate-update' }, onclick: pressUpdate }, GATE_TEXT.update) : show === 'unset' ? gateButtons(stop || [], 'note') : h('button', { class: 'btn', type: 'button', data: { k: 'gate-again' }, onclick: async ev => {
            const b = ev.currentTarget
            b.disabled = true; msg.textContent = 'Looking for the bridge…'
            if (!await recheckBridge() && gateBox.contains(b)) { b.disabled = false; msg.textContent = ''; setTimeout(() => { msg.textContent = 'The bridge has not answered yet. Check that it is running; Mote keeps looking.' }); if (document.activeElement === document.body) b.focus() }
          } }, GATE_TEXT.tryAgain),
          (!HOST || show === 'unset') && h('button', { class: 'btn sec', type: 'button', data: { k: 'gate-without' }, onclick: () => goWithout(show) }, GATE_TEXT.without)))]
    : []))
  if (!show && noteBox.hidden) { NOTE.size?.disconnect(); document.documentElement.style.removeProperty('--head-h') }
  if (inIt && !show) view.focus({ preventScroll: true })
}
function goWithout (what) {
  confirmBox(GATE_TEXT.without + '?', [h('p', {}, what === 'older' ? GATE_TEXT.withoutOlder : what === 'unset' ? GATE_TEXT.withoutUnset : GATE_TEXT.withoutHere)], [{ label: GATE_TEXT.without, padNo: true, run: () => { engine.dropGate(); if (engine.mode !== 'bridge') route() } }])
}
/* ---- what the bridge holds back, and the stop by hand (gate.js says what and in which words, this draws it) ---- */
// Nothing of it is drawn beside a bridge that cannot keep a stop (before 0.11). The buttons are for the person at this
// computer: no phone presses them (data-pad="no"), and the bridge takes them from this computer alone.
const GT = { busy: 0, stopping: false, said: null, sheet: null, read: false, trying: false, calledOff: false } // busy: how many changes the bridge has not answered yet; sheet: draws the open sheet anew; read: which VPNs there are was asked for; trying: a proxy, to use it; calledOff: and that was called off
const gateHere = () => { const g = engine.mode === 'bridge' ? shownGate(engine.gateNow(), engine.alive()) : null; return g && (GT.trying || g.trying) ? { ...g, trying: true, calledOff: GT.calledOff } : g }
// A key held down presses no button that has come under it: a sheet opens with the focus on its first one.
document.addEventListener('keydown', ev => { if (heldKey(ev) && ev.target.closest?.('#gate-group, #gate-mark, #gate-note, .nowgate, .gate-sheet, .howconnect, .waitchoose, #net-mark, #nets')) { ev.preventDefault(); ev.stopPropagation() } }, true)
/** What had the focus went with a press: the group has it then, not the page. */
const gateFocus = () => { if (document.activeElement === document.body && $('#modal').hidden) (document.getElementById('gate-group') || document.querySelector('.nowgate button'))?.focus({ preventScroll: true }) }
const gateClosed = () => closedNow(gateHere())
// not for a private torrent, where the page knows: Mote's own trackers are never asked for one
const noTrackers = hh => [entryAt(hh), HL.cache.get(hh)].some(e => e?.facts?.state === 'private') ? '' : unreached(gateHere())
const gateRow = k => gateModel(gateHere())?.rows.find(r => r.k === k)
// stop and go on share a name, so the keyboard stays on the button when one takes the other's place; not `disabled` meanwhile, for the same reason
const gateButtons = (acts, at) => acts.map((a, i) => {
  const k = `gate-${at}-${['stop', 'go'].includes(a.id) ? 'stop' : a.id}`
  const note = at === 'note' || at === 'advice'
  return h('button', { class: 'btn' + (note ? '' : ' sm') + (i || (['stop', 'off'].includes(a.id) && !note) || (a.id === 'set' && at === 'set') ? ' sec' : ''), type: 'button', 'aria-disabled': mustWait(a.id, GT) ? 'true' : null, data: { k, act: k, pad: 'no' }, onclick: ev => gateAct(a.id, ev) }, a.label)
})
function gateAct (id, ev) {
  if (mustWait(id, GT) || secondClick(ev)) return
  if (id === 'restart') return askRestart()
  if (id === 'choose') return openHow()
  // one press ends the reminder
  if (['ways', 'hint', 'never'].includes(id)) { PT.remind = false; drawGateNote() }
  // opening it is an answer too; a choice made in the sheet is sent after it (askGate), so that the choice counts
  if (id === 'ways') {
    const answered = atMost(engine.askGate('hint'), HINT_MS).then(() => { if (PT.answered === answered) PT.answered = null })
    PT.answered = answered
    return openHow(true)
  }
  if (id === 'more') {
    if (pageRoute().view !== 'network') return trafficSheet() // nobody is sent off their page: the same switches, here
    BR.focus = 'gate-group'
    return void showBridge({ quiet: true })
  }
  if (id === 'vpn') return holdTo()
  if (id === 'proxy' || (id === 'set' && !gateHere()?.can.vpn)) return proxyForm()
  if (id === 'set') return chooseVpn()
  askGate(['saveGo', 'useAgain'].includes(id) ? 'go' : id) // also off: what then happens stands beside each such button
}
// The press is the answer: with one VPN connected it is held to at once, else the owner chooses. Which there are is asked now.
async function holdTo () {
  if (GT.busy) return
  const shown = holdPress(gateHere())
  GT.busy++; drawGate()
  await engine.readGate()
  GT.busy--; drawGate()
  const p = holdAfter(shown, holdPress(gateHere()))
  if (p?.act === 'vpn') askGate('vpn', p); else if (p?.act === 'set') chooseVpn(true)
}
/** quiet: what failed is said by the caller. -> its words, '' when it was done */
async function askGate (kind, more, quiet = false) {
  if (mustWait(kind, GT)) return GATE_TEXT.busyHere
  const long = kind === 'proxy' // up to 45 s, and all torrent traffic can be stopped meanwhile: only the proxy waits
  if (long) GT.trying = true; else GT.busy++
  if (kind === 'stop') GT.stopping = true
  GT.said = null; drawGate()
  const tried = !!gateHere()?.trying
  if (['off', 'vpn', 'proxy'].includes(kind)) await PT.answered // a choice goes after the reminder's answer; a stop waits for nothing
  const r = await engine.askGate(kind, more)
  if (kind === 'off' && tried && !r.text) GT.calledOff = true
  if (long) GT.trying = false; else GT.busy--
  if (kind === 'stop') GT.stopping = false
  GT.said = { text: r.unsaved ? '' : r.text, of: gateKey(gateHere()) } // a stop that was not saved is said by the group itself
  drawGate(); if (!long) gateFocus()
  if (r.text) { if (!quiet) toast(r.text, 'bad') } else if (!['hint', 'never', 'again'].includes(kind)) { // the reminder's answers change nothing of the traffic
    if (gateDone(kind, r.gate) === checkingWords(r.gate)) PT.wait.sayOnce() // the answer says it: a press meanwhile does not say it again
    toast([gateDone(kind, r.gate), doneBut(kind, r.gate)].filter(Boolean).join(' ')) // of the answer itself: what is shown may still be the one before
  }
  return r.text
}
/** A sheet that follows the bridge while it is open. parts(close): what is in it, or null: nothing any more. key: what a redraw depends on. */
function gateSheet (key, parts) {
  const box = h('div', { class: 'gate-sheet', data: { pad: 'no' } }); let drawn = null
  const draw = () => {
    const now = JSON.stringify([key(), GT.busy, GT.stopping]); if (now === drawn) return
    drawn = now
    const k = box.contains(document.activeElement) && document.activeElement.dataset.k
    const inside = parts(() => close())
    if (!inside) return close?.()
    box.replaceChildren(...inside.filter(Boolean))
    if (k) (box.querySelector(`[data-k="${k}"]`) || box.querySelector('[data-k=gate-close]'))?.focus()
  }
  let close = null; draw()
  if (!box.firstChild) return
  close = modal(box) // once it is filled: it takes its name and the first button from there
  GT.sheet = draw
  box.closest('.dlg').addEventListener('closed', () => { if (GT.sheet === draw) GT.sheet = null; setTimeout(gateFocus) })
  return close
}
const sheetHead = text => h('h3', { id: 'gate-sheet-h' }, text)
// in a sheet of the choice, the second click of a double click shuts nothing: the sheet would go unseen
const sheetClose = close => h('button', { class: 'btn sm sec', type: 'button', data: { k: 'gate-close' }, onclick: ev => { if (!(secondClick(ev) && ev.currentTarget.closest('.dlg.slip'))) close() } }, 'close')
/** Which connection to hold to. A press on one is the answer. */
function chooseVpn (fresh = false) {
  const atStart = gateHere()?.why === 'choose' // then it goes when the choice is made elsewhere
  const look = async () => { if (GT.busy) return; GT.busy++; drawGate(); await engine.readGate(); GT.busy--; drawGate() }
  const shut = gateSheet(() => [choiceOf(gateHere()), gateHere()?.why], close => {
    const c = choiceOf(gateHere()); if (!c || (atStart && gateHere().why !== 'choose')) return null
    const busy = GT.busy ? 'true' : null
    return [sheetHead(GATE_TEXT.choose), h('p', { role: 'status' }, c.text),
      c.list.length > 0 && h('ul', { class: 'gate-list' }, c.list.map(o => h('li', {}, h('span', {}, h('b', {}, o.name), o.text && h('small', {}, o.text)),
        o.can && h('button', { class: 'btn sm', type: 'button', 'aria-disabled': busy, 'aria-label': `${GATE_TEXT.holdTo}: ${o.name}`, data: { k: 'gate-to-' + o.id }, onclick: ev => { if (GT.busy || secondClick(ev)) return; close(); askGate('vpn', o) } }, GATE_TEXT.holdTo)))),
      h('div', { class: 'foot wraps' }, h('span', {}), h('span', { class: 'acts' }, sheetClose(close), h('button', { class: 'btn sm sec', type: 'button', 'aria-disabled': busy, data: { k: 'gate-look' }, onclick: look }, GATE_TEXT.look)))]
  })
  document.querySelector('.gate-sheet [data-k=gate-close]')?.focus() // no connection is chosen by the key that opened this
  if (atStart) dropWithDialog(shut)
  if (!fresh) look()
}
/** The proxy's form, no <form>, which a browser would offer to save. The password is taken out of its field as it is sent, and nothing keeps it. */
function proxyForm () {
  const now = gateHere()?.proxy; const was = now?.by === 'owner' ? now : null // one a plugin proposed does not become the owner's by a press
  let busy = false; let using = false; let open = true
  const input = (label, name, value, more) => { const el = h('input', { name, value, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', data: { pad: 'no' }, ...more }); return [el, h('label', { class: 'field' }, h('span', {}, label), el)] }
  const [host, hostRow] = input('address', 'proxy-host', was?.host ?? '', { placeholder: 'proxy.example.org' })
  const [port, portRow] = input('port', 'proxy-port', String(was?.port ?? 1080), { inputmode: 'numeric' })
  const [user, userRow] = input('name', 'proxy-user', '', { placeholder: 'if it wants a login' })
  const [pass, passRow] = input('password', 'proxy-pass', '', { type: 'password', autocomplete: 'new-password' })
  const msg = h('p', { class: 'small gate-msg', role: 'status' })
  const say = (text, bad = false) => { msg.classList.toggle('bad', bad); setText(msg, text) }
  const go = async (test, ev) => {
    if (busy || secondClick(ev)) return
    if (GT.trying) return say(GATE_TEXT.proxyStill)
    const typed = { host: host.value, port: port.value, user: user.value, pass: pass.value }
    const { error } = askBody('proxy', typed); if (error) return say(error, true)
    pass.value = ''; busy = true; using = !test
    for (const b of buttons) b.setAttribute('aria-disabled', 'true')
    say(GATE_TEXT.proxyTrying)
    const r = test ? await engine.tryProxy(typed) : await askGate('proxy', typed, true).then(text => ({ ok: !text, text }))
    typed.pass = ''; busy = false
    for (const b of buttons) b.removeAttribute('aria-disabled')
    if (!open) { if (r.text) toast(r.text, r.ok ? '' : 'bad') } else if (!test && r.ok) close(); else say(r.text + (user.value ? ' ' + GATE_TEXT.passAgain : ''), !r.ok)
  }
  const buttons = [h('button', { class: 'btn sm sec', type: 'button', onclick: ev => go(true, ev) }, GATE_TEXT.proxyTest), h('button', { class: 'btn sm', type: 'button', onclick: ev => go(false, ev) }, GATE_TEXT.proxyUse)]
  const form = h('div', { class: 'gate-sheet', data: { pad: 'no' }, onkeydown: ev => { if (ev.key === 'Enter' && ev.target.matches('input')) { ev.preventDefault(); go(false) } } },
    h('h3', {}, GATE_TEXT.proxyHead), h('p', {}, GATE_TEXT.proxyNone),
    shownPresets().map(p => h('p', { class: 'small' }, h('button', { class: 'link', type: 'button', onclick: () => { host.value = p.host; port.value = p.port; user.focus() } }, p.name), ' ', p.words)),
    hostRow, portRow, userRow, passRow,
    was?.auth && h('p', { class: 'small' }, GATE_TEXT.proxyAuth), h('p', { class: 'small' }, GATE_TEXT.proxyLogin, ' ', GATE_TEXT.proxyHow), msg,
    h('div', { class: 'foot wraps' }, h('span', {}), h('span', { class: 'acts' }, h('button', { class: 'btn sm sec', type: 'button', onclick: ev => { if (!(secondClick(ev) && ev.currentTarget.closest('.dlg.slip'))) close() } }, 'close'), buttons)))
  const atStart = gateHere()?.why === 'choose'
  const close = modal(form)
  const follow = () => { const g = gateHere(); if (atStart && !busy && g && g.why !== 'choose') close() } // chosen in another browser
  GT.sheet = follow
  form.closest('.dlg').addEventListener('closed', () => { open = false; pass.value = ''; if (GT.sheet === follow) GT.sheet = null; if (busy && using) toast(GATE_TEXT.proxyClosed); setTimeout(gateFocus) })
  if (atStart) dropWithDialog(close)
  host.focus()
}
/* ---- before the first torrent: the one choice (protect.js says what, when and in which words) ---- */
// wait: the press that met it; pick: the first run's radio; block: what that block was last drawn from
// early: a torrent's page that was arrived at before the gate was heard (the address the page began with)
// shut: closes the choice's dialog; asked: what came of a press on its VPN row; refused: the torrent's page that asked while the choice was being proved
const PT = { wait: waitingPress(), pick: null, block: 'null', arrived: false, early: null, timer: null, looked: false, shut: null, asked: null, refused: null, remind: false, reminding: false, answered: null }
/**
 * A press that would start a torrent. byHand false: it starts nothing and says nothing. at: the address the press stands
 * on. -> true: nothing starts now
 */
function meetsChoice (again, byHand = true, at = pageHash()) {
  const g = gateHere(); const coming = comingNow(g)
  if (!coming && g?.why !== 'choose') { if (byHand) remindLater(); return false }
  if (!coming && g.brief) { engine.readGate(); return false } // only the stream's word so far: the bridge refuses it and says why
  const to = atPress(g, { byHand, coming, remote: PAD.byRemote, firstRun: pageRoute().view === 'home' && !!view.querySelector('.ufirst') })
  if (!to) return !coming
  if (to === 'told') toast(notHere(g, { remote: PAD.byRemote }))
  else if (to !== 'quiet') {
    PT.wait.keep(again, Date.now(), at)
    if (to === 'sheet') openHow()
    else if (to === 'wait') toast(whyWords(g))
    else if (PT.wait.sayOnce()) toast(checkingWords(g))
  }
  return true
}
// The reminder, at a start by hand: drawn only after the start was sent, never beside something that plays.
function remindLater () {
  const g = gateHere()
  if (PT.remind || !g || g.way !== 'direct' || !(g.editable || g.brief) || shownLately(reminded(), Date.now())) return
  const playing = !!S.video || (!!S.play && !audio.paused); const remote = !!PAD.byRemote
  const byHand = navigator.userActivation?.isActive !== false // the next song by itself is nobody's press
  setTimeout(async () => {
    await engine.readGate() // is a VPN running by now?
    if (!reminderOf({ gate: gateHere(), byHand, playing, remote })) return
    PT.remind = true; drawGateNote()
  })
}
// When the line was last drawn here. Of this browser alone: not in the library, so never synced or exported.
const REMINDED = 'mote:reminded'
function reminded () { try { return localStorage.getItem(REMINDED) } catch { return null } }
function keepReminded () { try { localStorage.setItem(REMINDED, String(Date.now())) } catch { /* it comes again, no worse */ } }
const comingNow = g => PT.wait.coming(g, Date.now(), engine.knowsNoGate())
// An add starts nothing: while the choice is being proved it leaves the waiting press alone.
const meetsAdd = () => { if (!comingNow(gateHere())) meetsChoice(() => {}) }
const choiceOpen = () => !!document.querySelector('#modal .choosing, .choice-at')
// A press lives only while something of the choice is open here or being tried. Asked a moment later: one dialog gives
// way to the next, and a press on a row sends what it asks, first.
const settleChoice = () => setTimeout(() => PT.wait.settle(gateHere(), { open: choiceOpen(), tried: GT.busy > 0 || GT.trying || !!gateHere()?.trying }, Date.now()))
// Another page, by nothing the press did (a link, Back): the press stays where it was made, and the choice's dialog with it.
addEventListener('hashchange', e => {
  const now = pageHash(); if (RD.at.under(RM.at.under(new URL(e.oldURL).hash)) === now) return
  PT.wait.turned(now)
  if ($('#modal .choosing')) PT.shut?.()
})
// Every gate that is heard: the waiting press goes on once, the first run's block follows.
function choiceMoved () {
  holdPressWhileChoosing()
  const r = PT.wait.look(gateHere(), Date.now(), engine.knowsNoGate())
  if (r.act === 'again') setTimeout(r.press) // after the sheet has gone
  else if (r.act === 'say') toast(r.text, 'bad')
  const g = gateHere(); const e = PT.early
  if (e && g && !g.brief) {
    PT.early = null
    if (beingProved(g)) PT.refused = e.hash // asked before the gate was heard, and refused
    else if (pageRoute().view === 'torrent' && pageRoute().hash === e.hash && Date.now() - e.at < WAIT_MS) meetsChoice(() => again(e.hash, e.again))
  }
  if (PT.refused && g && !g.silent && g.way !== 'closed') reread(PT.refused)
  const block = JSON.stringify(choiceModel(gateHere(), { first: true }))
  if (block !== PT.block) { PT.block = block; if (pageRoute().view === 'home') refreshSection(true) }
  lookWhileWaiting()
  settleChoice()
}
const vpnRowState = () => choiceModel(gateHere(), { remind: PT.reminding })?.rows.find(r => r.id === 'vpn')?.state
const choiceShown = () => !!document.querySelector('.choice-at')
// Only while the VPN row is on the screen and waits: which connections there are is asked, else nobody would see it come.
function lookWhileWaiting () {
  const at = choiceShown() && vpnRowState()
  if (at !== 'looking') PT.looked = false
  else if (!PT.looked) { PT.looked = true; engine.readGate() }
  if (at === 'waiting') PT.timer ||= setInterval(() => { if (!choiceShown() || vpnRowState() !== 'waiting') { clearInterval(PT.timer); PT.timer = null } else if (!GT.busy) engine.readGate() }, 5000)
}
addEventListener('focus', () => { if (choiceShown() && vpnRowState() === 'waiting' && !GT.busy) engine.readGate() })
// On a torrent's page whose choice was closed: it says so, and choosing from there starts what the page shows.
function paintWaiting (asks, hash) {
  if (V.notice.dataset.text === asks.text) return
  V.notice.dataset.text = asks.text
  V.notice.replaceChildren(asks.text + ' ', asks.choose ? h('button', { class: 'btn sm waitchoose', type: 'button', data: { k: 'wait-choose', pad: 'no' }, onclick: ev => { if (secondClick(ev)) return; PT.wait.keep(() => again(hash, route), Date.now(), pageHash()); openHow() } }, GATE_TEXT.chooseHow) : '')
}
// The gate opened: the page that was refused meanwhile is drawn again. It shows what is there and plays nothing.
function reread (hash) {
  PT.refused = null
  if (pageRoute().view !== 'torrent' || pageRoute().hash !== hash || S.live.get(hash)?.ready) return
  if (pageRoute().idx != null) putPage(href.torrent(hash))
  S.autoplay = null
  again(hash, route)
}
// What was tried before the gate was heard was refused: its object would be handed out again, and ask nothing.
function again (hash, press) {
  const t = S.live.get(hash); if (t && !t.ready) { S.live.delete(hash); engine.destroy(t) }
  press()
}
// The 2 minutes of the waiting press do not run meanwhile (protect.js).
const holdPressWhileChoosing = () => PT.wait.hold(!!$('#modal .choosing') || !!gateHere()?.trying, Date.now())
// A dialog of the choice: the click that opened it does not close it, and the press that waited goes with it, unless a
// choice is on its way (another dialog, a VPN or a proxy being asked for).
function dropWithDialog (shut) {
  PT.shut = shut
  $('#modal .gate-sheet')?.classList.add('choosing')
  $('#modal .dlg')?.classList.add('slip')
  holdPressWhileChoosing()
  $('#modal .dlg')?.addEventListener('closed', settleChoice)
}
/** -> true: it opened a dialog of its own. */
function makeChoice (id) {
  const m = choiceModel(gateHere(), { remind: PT.reminding }); const row = m?.rows.find(r => r.id === id)
  if (!row) return false
  if (id === 'off') askGate('off')
  else if (id === 'proxy') proxyForm()
  else if (row.state === 'ready') holdTo()
  else if (row.state === 'choose') chooseVpn()
  else { openHow(); engine.readGate() } // no VPN yet: the sheet says so and looks again
  return id === 'proxy' || (id === 'vpn' && row.state !== 'ready')
}
/** remind: from the reminder's line, with the choice long made. */
function openHow (remind = false) {
  if (document.querySelector('.choice-sheet')) return
  PT.asked = null; PT.reminding = remind
  const model = () => choiceModel(gateHere(), { asked: PT.asked, remind })
  // asked for a VPN that was not there: it says that it looks, and what it found
  const lookForVpn = async () => {
    if (PT.asked === 'looking') return
    PT.asked = 'looking'; GT.sheet?.()
    await engine.readGate()
    PT.asked = 'looked'; GT.sheet?.()
  }
  const born = performance.now()
  const shut = gateSheet(model, close => {
    const m = model(); if (!m) return null
    const press = (r, ev) => {
      if (GT.busy || backdropSlip(ev.detail, ev.timeStamp - born)) return // as the backdrop: not the click that opened it
      if (r.id === 'off' && remind) { makeChoice(r.id); close() } // the way stays direct: nothing else would shut it
      else if (r.id === 'off' || r.id === 'proxy') makeChoice(r.id); else if (r.state === 'ready' || r.state === 'choose') holdTo(); else lookForVpn()
    }
    return [h('div', { class: 'choice-sheet choice-at' }, sheetHead(GATE_TEXT.howHead), h('p', {}, m.line),
      h('ul', { class: 'choice-list' }, m.rows.map(r => h('li', {},
        r.state !== 'say' && h('button', { class: 'btn sec', type: 'button', 'aria-disabled': GT.busy ? 'true' : null, 'aria-describedby': 'choice-' + r.id, data: { k: 'choice-' + r.id, pad: 'no' }, onclick: ev => press(r, ev) }, r.label),
        h('p', { class: 'small', id: 'choice-' + r.id, role: r.id === 'vpn' ? 'status' : null }, r.follows),
        r.also && ownConnection(ev => { if (!(GT.busy || backdropSlip(ev.detail, ev.timeStamp - born))) chooseVpn() }))))),
    h('div', { class: 'foot wraps' }, h('span', {}), h('span', { class: 'acts' }, sheetClose(close)))]
  })
  if (!document.querySelector('.choice-sheet')) return
  document.querySelector('.gate-sheet [data-k=gate-close]')?.focus() // nothing is chosen by the key that opened this
  dropWithDialog(shut)
  lookWhileWaiting()
}
// The quiet second way of a VPN row that sees none: the list of connections, each said for what it looks like.
const ownConnection = onclick => h('button', { class: 'link', type: 'button', data: { k: 'choice-own', pad: 'no' }, onclick }, PROTECT_TEXT.own)
// Under the first run's rows, nothing preselected: "start" sends what was picked.
function howBlock (off) {
  const m = choiceModel(gateHere(), { first: true }); if (!m) return null
  setTimeout(lookWhileWaiting) // once it stands on the page
  return h('fieldset', { class: 'howconnect choice-at' }, h('legend', {}, m.head), h('p', {}, m.line),
    m.rows.map(r => r.state === 'say' ? h('p', { class: 'small' }, r.follows) : h('div', { class: 'how' },
      h('input', { type: 'radio', name: 'how', id: 'how-' + r.id, checked: PT.pick === r.id || null, disabled: off, 'aria-describedby': 'how-' + r.id + '-d', data: { k: 'how-' + r.id }, onchange: () => { PT.pick = r.id } }),
      h('div', {}, h('label', { for: 'how-' + r.id }, r.label), h('p', { class: 'small', id: 'how-' + r.id + '-d' }, r.follows),
        r.also && ownConnection(ev => { if (!(off || GT.busy || secondClick(ev))) chooseVpn() })))))
}
/** Under "fetching now". */
function gateLine () {
  const r = gateRow('stop')
  return r && h('div', { class: 'nowgate' }, h('p', { class: 'small' }, r.text), gateButtons(r.acts, 'now'))
}
// It shows what the bridge says, so it turns only once that has done it
const gateSwitch = r => h('label', { class: 'opt', for: 'gate-hold' },
  h('input', { id: 'gate-hold', type: 'checkbox', checked: r.on || null, disabled: r.locked || null, 'aria-disabled': GT.busy ? 'true' : null, data: { k: 'gate-hold', pad: 'no' }, 'aria-describedby': 'gate-hold-n', onclick: ev => { ev.preventDefault(); if (!GT.busy) gateAct(r.on ? 'off' : 'vpn', ev) } }), r.label)
// the owner connected the VPN in its own program and comes back
addEventListener('focus', () => { const g = gateHere(); if (g?.can.vpn && g.editable && !GT.busy && document.getElementById('gate-group')) engine.readGate() })
/** The group in the settings' tab "network". */
function gateGroup () {
  const g = gateHere(); if (!g) GT.read = false; else if (g.can.vpn && g.editable && !g.offer && !g.silent && !GT.read) { GT.read = true; engine.readGate() }
  const m = gateModel(g); const said = stillSaid(GT.said, gateHere())
  if (!m?.rows.length) return null
  return h('fieldset', { class: 'bgroup', id: 'gate-group', tabindex: '-1', data: { pad: 'no' } }, h('legend', {}, 'torrent traffic'),
    m.rows.map(r => h('div', { class: 'bfield' }, r.k === 'hold' ? gateSwitch(r) : h('span', {}, r.label), h('small', { id: `gate-${r.k}-n` }, r.text, r.k === 'stop' && [' ', docsLink('more', 'bridge', 'stopping-all-torrent-traffic', 'gate-more')]), r.acts.length > 0 && h('p', {}, gateButtons(r.acts, 'set')))),
    said && h('p', { class: 'small bad' }, said), m.note && h('p', { class: 'small' }, m.note),
    remindRow(gateHere()) && h('p', {}, gateButtons(remindRow(gateHere()).acts, 'set')))
}
// The group “torrent traffic” of the tab “network” in a sheet, for a press anywhere else.
const trafficSheet = () => gateSheet(() => [gateModel(gateHere()), stillSaid(GT.said, gateHere()), remindRow(gateHere())], close => {
  const group = gateGroup()
  return group && [sheetHead('torrent traffic'), h('div', { class: 'bset gate-traffic' }, group), h('div', { class: 'foot wraps' }, h('span', {}), h('span', { class: 'acts' }, sheetClose(close)))]
})
// The mark's sheet: what holds back, why, and what may be pressed. It follows the bridge while it is open.
$('#gate-mark').onclick = () => { openMark(); if (gateHere()?.proxy) engine.readGate() } // how long ago it was checked is told only when it is asked
const openMark = () => gateSheet(() => markOf(gateHere()), close => {
  const mark = markOf(gateHere()); if (!mark) return null
  return [sheetHead(mark.word), h('p', { role: 'status' }, mark.text), mark.acts.some(a => a.id === 'off') && h('p', { class: 'small' }, offWords(gateHere())),
    h('div', { class: 'foot wraps' },
      h('button', { class: 'link', type: 'button', data: { k: 'gate-settings' }, onclick: ev => { close(); gateAct('more', ev) } }, 'torrent traffic'), h('span', { class: 'acts' }, sheetClose(close), gateButtons(mark.acts, 'sheet')))]
})
const WAY = { said: '' }
function drawGate () {
  if (!gateHere()?.trying) GT.calledOff = false
  header({ gate: markOf(gateHere()) }); GT.sheet?.()
  choiceMoved(); drawNets()
  const way = JSON.stringify(othersSee(gateHere()))
  if (way !== WAY.said) { WAY.said = way; drawFinds() } // the line about what others see follows the way
  drawGateNote(); drawNow()
  // in a sheet the group is drawn by the sheet
  const onTab = pageRoute().view === 'network'; const was = onTab && document.getElementById('gate-group'); const now = onTab && gateGroup()
  if (was && now) {
    const inIt = was.contains(document.activeElement); const fk = inIt && focusKeyOf(document.activeElement)
    was.replaceWith(now)
    if (inIt) ((fk && byFocusKey(fk)) || now).focus({ preventScroll: true })
  } else if (!was !== !now && !typing()) showBridge({ quiet: true })
}
engine.onGate(drawGate)
engine.onGate(() => FIND.poke()) // words that waited for the choice of how torrents connect
// The bridge was heard to hold torrents while this browser had some of its own: they were ended, and what played from them ends too.
engine.whenEnded(hashes => {
  const mine = x => !!x && hashes.includes(x.hash)
  const seen = mine(tv) || mine(S.play) || mine(S.opening) || hashes.some(hh => hh === S.cur || S.saving.has(hh) || handedHere.has(hh))
  if (mine(tv)) closeTheater(true)
  if (mine(S.play) || mine(S.opening)) stopAudio()
  if (seen) toast(GATE_TEXT.ended, 'bad') // background reading ends without a word
})
// A plugin's request or picture, or a repository, asked for by this browser itself: never past a hold. A bridge that was
// just found has not said yet whether it has one. What is under way when a hold is heard ends.
const DIRECT = directSender({
  known: async () => { if (engine.mode === 'bridge' && !C.state) await soon(refreshCache()) },
  may: () => engine.mayGo('plugin'),
  fetch: (url, init) => fetch(url, init)
})
const goDirect = DIRECT.send
engine.onGate(() => { if (engine.held()) DIRECT.end() })
function noteDone () { NOTE.done = NOTE.token; NOTE.store.drop(); hideNote() }
// answered in another tab
addEventListener('storage', e => { if (e.key === DOOR_NOTE && !e.newValue && !noteBox.hidden) { NOTE.done = NOTE.token; hideNote() } })
// Once by itself; after a failure ok tells again, and else the next load shows the notice (watchNotice). token: the bridge it
// was shown for, also when ok has taken it away meanwhile. -> did it arrive?
async function tellSeen (token) {
  if (!noticeStands({ noted: token, live: engine.liveToken(), saved: engine.savedPairing()?.token })) return false
  try { doorSet(await engine.setDoor({ told: true })); return true } catch { return false }
}
async function refuseDoor (b) {
  if (b.getAttribute('aria-disabled')) return
  NOTE.watch?.rest()
  if (!noteStands()) return hideNote() // another bridge by now: that one was not asked about
  b.setAttribute('aria-disabled', 'true'); setText(b, DOOR_TEXT.saving)
  try { const of = NOTE.token; doorSet(await engine.setDoor({ on: false })); if (NOTE.token === of) noteDone(); toast(DOOR_TEXT.turnedOff) } catch (e) {
    b.removeAttribute('aria-disabled'); setText(b, DOOR_TEXT.off)
    toast(e.message || 'not saved', 'bad')
  }
}
function doorSet (info) { if (BR.info) BR.info = info; showBridge({ quiet: true }) }

/* the front page (front.js decides and words it) */

const FRONT = { form: null, busy: null, widths: FRONT_COLS.map(([w, n]) => [matchMedia(`(min-width: ${w}px)`), n]) }
for (const [mq] of FRONT.widths) mq.addEventListener('change', () => { if (view.querySelector('.fr-tiles')) refreshSection(true) })
const newTab = (text, to) => h('a', { class: 'link', href: to, target: '_blank', rel: 'noopener', data: { pad: 'no' } }, text)
const words = list => list.map(x => x.b ? h('b', {}, x.b) : x.code ? h('span', { class: 'mono' }, x.code) : x)
const frontDoc = l => docsLink(l.text, l.page)
function declineBridge () {
  lib.setPref(PREF, 1)
  showSection(pageRoute(), { quiet: true })
  ;(byFocusKey('k:front-get') || view).focus({ preventScroll: true })
}
const getBridge = () => h('button', { class: 'link', type: 'button', data: { pad: 'target', k: 'front-get' }, onclick: () => bridgeHelp() }, FRONT_TEXT.get)
const withoutBridge = (text = FRONT_TEXT.declineLong) => h('button', { class: 'link', type: 'button', data: { pad: 'target', k: 'front-without' }, onclick: declineBridge }, text)

// Words with ' · ' between them; what is false is left out.
const dotted = (...kids) => kids.filter(Boolean).flatMap((k, i) => i ? [' · ', k] : [k])
// The field for a link and the line under it; without the field (box) only what works there. A redraw keeps the field
// as it stands, with what is being typed.
function linkBox ({ whole, box }, quiet) {
  if (box && !FRONT.form?.isConnected) FRONT.form = openForm()
  return [box && FRONT.form, quiet,
    h('p', { class: 'hint' }, dotted(
      box && h('button', { class: 'link', type: 'button', onclick: chooseFile }, FRONT_TEXT.choose),
      box && h('button', { class: 'link', type: 'button', title: FRONT_TEXT.sampleNote, 'aria-description': FRONT_TEXT.sampleNote, data: { pad: 'no' }, onclick: () => openMagnet(DEMO) }, FRONT_TEXT.sample),
      h('a', { class: 'link', href: href.backup() }, FRONT_TEXT.import),
      frontDoc(FRONT_TEXT.how), !whole && h('a', { class: 'link', href: href.about() }, FRONT_TEXT.about)))]
}
function frontBridge (p) {
  const line = (...kids) => h('p', { class: 'fr-quiet' }, dotted(...kids))
  const remote = p.remote && h('p', { class: 'fr-quiet' }, p.remote.before, frontDoc(p.remote.link), p.remote.after)
  const top = [h('h2', { id: 'fr-bridge' }, p.title), h('p', {}, p.lead), p.required && h('p', { class: 'notice' }, p.required)]
  if (p.state === 'ios') return [...top, remote]
  if (p.state === 'connected') return [...top, line(FRONT_TEXT.connected, h('a', { class: 'link', href: href.bridge(), data: { pad: 'target' } }, FRONT_TEXT.connectedLink))]
  if (p.state === 'looking') return [...top, noBridge(), doorBox()]
  if (p.state === 'folded') return [...top, line(getBridge())]
  const { again, msg } = startedButton()
  const b = p.button
  return [...top,
    h('p', { class: 'fr-go' }, b.href
      // the file, and what to do with it: the steps come with the press
      ? h('a', { class: 'btn', href: b.href, download: '', data: { pad: 'no', k: 'front-go' }, onclick: () => { bridgeHelp(platform, true) } }, b.text)
      : h('button', { class: 'btn', type: 'button', data: { pad: 'target', k: 'front-go' }, onclick: () => bridgeHelp() }, b.text)),
    line(p.others && h('button', { class: 'link', type: 'button', data: { pad: 'target', k: 'front-others' }, onclick: () => bridgeHelp() }, FRONT_TEXT.others), p.started && again, p.decline && withoutBridge(FRONT_TEXT.decline)),
    p.started && h('p', { class: 'fr-msg' }, msg), p.door && doorBox()]
}
function frontTile (x) {
  const inside = [h('b', {}, x.name), h('span', { class: 'fr-line' }, x.tagline)]
  if (x.installed) return h('a', { class: 'fr-tile', href: href.plugins(), data: { pad: 'no', k: 'front-pl:' + x.id } }, inside, h('span', { class: 'fr-state' }, FRONT_TEXT.installed))
  // installing is for the person at the screen, never a remote's (as in settings, plugins)
  return h('button', { class: 'fr-tile', type: 'button', title: FRONT_TEXT.see, data: { pad: 'no', k: 'front-pl:' + x.id }, 'aria-disabled': FRONT.busy ? 'true' : null, onclick: () => frontPlugin(x.id) },
    inside, h('span', { class: 'fr-state' }, FRONT.busy === x.id ? FRONT_TEXT.seeing : ''))
}
const frontPlugins = p => h('section', { class: 'fr-plugins', 'aria-labelledby': 'fr-plugins' },
  h('div', { class: 'fr-head' }, h('h2', { id: 'fr-plugins' }, FRONT_TEXT.plugins), h('p', {}, FRONT_TEXT.pluginsLead, ' ', frontDoc(FRONT_TEXT.pluginsHow))),
  h('div', { class: 'fr-tiles', style: { gridTemplateColumns: `repeat(${p.cols}, minmax(0, 1fr))` } }, p.list.map(frontTile),
    h('a', { class: 'fr-tile more', href: href.plugins(), style: { gridColumn: `span ${p.span}` }, data: { pad: 'no', k: 'front-more' } }, p.more)))

const ownRepo = () => PL.repos.find(x => canonRepo(x.repo.address) === canonRepo(SUGGESTED_REPO))
// The press that adds Mote's own repository (as "add it" does in settings) and opens the consent dialog for one plugin
// of it. Nothing is installed here.
async function frontPlugin (id) {
  if (FRONT.busy) return
  const at = pageHash()
  const redraw = () => { if (pageHash() === at) refreshSection(true) }
  FRONT.busy = id; redraw(); say(FRONT_TEXT.seeing)
  try {
    if (!ownRepo()) await addRepo(SUGGESTED_REPO)
    const r = ownRepo()
    // read now, and again when the last time this plugin could not be
    if (r && !pluginIn(r, id).entry) await (r.loading ? r.reading : loadRepo(r))
    if (pageHash() !== at || !$('#modal').hidden) return // the user went on
    const { entry, error } = pluginIn(r, id)
    if (entry) await installFromRepo(r, entry)
    else toast(error, 'bad')
  } finally { FRONT.busy = null; drawFrontButtons() }
}
// The tiles again as they were: also under the dialog that is open now, which hands the focus back to one of them.
function drawFrontButtons () {
  for (const b of view.querySelectorAll('button.fr-tile')) { b.removeAttribute('aria-disabled'); setText(b.querySelector('.fr-state'), '') }
}

const nothingHere = () => !lib.all().length && !merged().remote.size
const frontFacts = about => ({
  about, door: doorOffered(), bridge: engine.mode === 'bridge', looking: LOOK.on, platform, declined: !!lib.pref(PREF), webrtc: engine.supported(), empty: nothingHere(), cols: FRONT.widths.find(([mq]) => mq.matches)?.[1] ?? 1, installed: PL.host ? PL.host.list().map(p => p.id) : null
})
/** The front page's children, or null where home shows the library. */
function frontView (about = false, quiet = null) {
  const m = HOST ? appFrontModel(frontFacts(about)) : frontModel(frontFacts(about))
  return m && drawFront(m, quiet, about)
}
function drawFront (m, quiet, about = false) {
  const plugins = m.plugins && frontPlugins(m.plugins)
  if (!m.whole) return [h('section', { class: 'welcome' + (plugins ? ' with-parts' : '') }, linkBox(m, quiet)), plugins && h('div', { class: 'front' }, plugins)]
  return [h('div', { class: 'front' },
    h('div', { class: 'fr-top' + (m.bridge ? '' : ' alone') },
      h('section', { class: 'fr-lead' }, h('h1', {}, FRONT_TEXT.title), h('p', {}, m.lead), linkBox(m, quiet)),
      m.bridge && h('section', { class: 'fr-bridge', 'aria-labelledby': 'fr-bridge' }, frontBridge(m.bridge))),
    plugins,
    h('footer', { class: 'fr-foot' },
      h('p', {}, dotted(FRONT_TEXT.open, newTab(SOURCE.repo.replace('https://', ''), SOURCE.repo))),
      h('p', {}, dotted(FRONT_TEXT.privacy, frontDoc(FRONT_TEXT.privacyLink))), about && h('p', { class: 'fr-credits' }, FRONT_TEXT.credits)))]
}
function codeBlock (code) {
  const btn = h('button', { class: 'link', onclick: async () => { try { await navigator.clipboard.writeText(code); btn.textContent = 'Copied' } catch { toast('Could not copy. Select the text instead.', 'bad') } } }, 'Copy')
  return h('div', { class: 'code' }, h('pre', { tabindex: '0' }, code), btn)
}

async function handleShare (str, v) {
  let s
  try { s = v === 2 ? decodeLink(str) : await decodeShare(str) } catch { toast('That share link is damaged.', 'bad'); putPage(''); return showSection(parseRoute('')) }
  const cur = lib.get(s.hash)
  if (!netOf(s.hash)) lib.upsert(s.hash, { n: cur?.n || s.name, tr: libraryTrackers(cur?.tr, s.trackers) })
  if (s.time && s.file != null) S.start.set(key(s.hash, s.file), s.time)
  if (s.play) S.autoplay = { hash: s.hash, idx: s.file }
  putPage('#/t/' + s.hash)
  return showTorrent(s.hash, null)
}

// `#l=`: the link leaves the address, and only its card shows
function showNetLink (value) {
  const link = netFromHash(value)
  putPage('')
  showSection(parseRoute(''))
  if (link) NETCARD.open(link); else toast(NL_TEXT.notOpened, 'bad')
}

async function openMagnet (uri) {
  const m = parseMagnet(uri)
  if (!m) return toast('Not a magnet link.', 'bad')
  const cur = lib.get(m.hash)
  if (!netOf(m.hash)) lib.upsert(m.hash, { n: cur?.n || m.name, tr: libraryTrackers(cur?.tr, m.trackers) })
  noteTold(m.hash, trackersTold(m))
  lib.touch(m.hash)
  const target = '#/t/' + m.hash
  if (location.hash === target) { PT.arrived = true; return route() }
  location.hash = target
}

async function openTorrentFile (file) {
  if (meetsChoice(() => openTorrentFile(file))) return
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const t = await engine.add(bytes)
    attach(t)
    lib.upsert(t.infoHash, { n: t.name || file.name.replace(/\.torrent$/i, ''), tr: libraryTrackers(lib.get(t.infoHash)?.tr, t.announce) })
    location.hash = '#/t/' + t.infoHash
  } catch (err) {
    toast(/duplicate/i.test(err.message) ? 'That torrent is already open.' : err.held ? err.message : 'Could not read torrent: ' + err.message, 'bad')
  }
}

async function openInput (text) {
  text = (text || '').trim()
  if (!text) return
  if (/^magnet:/i.test(text)) return openMagnet(text)
  if (/^[0-9a-f]{40}$/i.test(text)) return openMagnet('magnet:?xt=urn:btih:' + text)
  if (/#m=/.test(text)) { const u = text.slice(text.indexOf('#m=')); location.hash = u; return }
  const link = linkIn(text)
  if (link) return openLink(link)
  toast('Expected a magnet link, info-hash or .torrent file.', 'bad')
}

/* ------------------------------------------------------------------ sections */

// Icon button: the label is both the tooltip and the accessible name.
function ib (name, label, onclick, { cls = '', tip = label, ...rest } = {}) {
  return h('button', { class: ('ib ' + cls).trim(), type: 'button', title: tip, 'aria-label': label, onclick, ...rest }, icon(name))
}
// A picture is a key into the detail store (IndexedDB). One already in memory is drawn at once;
// otherwise the element carries data-th and fillArt() paints it when the read comes back, so a
// screen never waits on IndexedDB to appear.
// own: the item's own picture (catalog.js ownTh), drawn under a poster that is only an address
function artProps (th, seed, own) {
  // a Cinemeta poster is drawn from its checked address (mediainfo.js posterBackground); nothing else from outside
  const poster = posterBackground(th, own && (own.startsWith('data:') ? own : lib.cachedThumb(own)))
  if (poster) return { style: { backgroundImage: poster, backgroundColor: tileTone(seed ?? th) }, data: { lk: '' } }
  const url = !th ? null : th.startsWith('data:') ? th : lib.cachedThumb(th)
  if (url) return { style: { backgroundImage: `url(${url})` }, data: MI.pics.has(th) || MI.shownPics.has(th) || MI.wholePics.has(th) ? { lk: '' } : null }
  if (th && url === undefined) wantArt(th)
  return { style: seed != null ? { backgroundColor: tileTone(seed) } : null, data: th && url === undefined ? { th } : null }
}
const artWanted = new Set()
let artTimer = null
function wantArt (k) {
  artWanted.add(k)
  if (!artTimer) artTimer = setTimeout(fillArt, 0)
}
async function fillArt () {
  artTimer = null
  const keys = [...artWanted]; artWanted.clear()
  await Promise.all(keys.map(async k => {
    const url = await lib.thumb(k)
    for (const el of document.querySelectorAll(`[data-th="${CSS.escape(k)}"]`)) {
      delete el.dataset.th
      if (url) { el.style.backgroundImage = `url(${url})`; el.style.backgroundColor = '' } else if (el.dataset.mt != null) {
        const made = madeArt(el.dataset.mt, el.dataset.ms, +el.dataset.my || undefined)
        Object.assign(el.style, made.style); el.classList.add('gen'); el.prepend(...made.kids.filter(Boolean))
      }
    }
  }))
}
const KIND_LABEL = { movie: 'movie', series: 'series', episode: 'episode', video: 'video', album: 'album', music: 'music', track: 'track', audiobook: 'audiobook', images: 'photos', ebook: 'book', other: 'files' }
const SECTION_VIEWS = new Set(['home', 'about', 'movies', 'movie', 'collection', 'shows', 'show', 'music', 'artist', 'album', 'playlist', 'audiobooks', 'book', 'files', 'disk'])
const REFRESH_VIEWS = SECTION_VIEWS

// The catalog is rebuilt lazily: only when something reads it after the library changed.
let catalog = null
let catalogRev = -1
const BI = { info: null, rev: 0, timer: null, drawn: 0 } // what was looked up about books (bookinfo.js)
// ... and about films, shows and albums (mediainfo.js); pics: the pictures that came from there, drawn whole
// (shownPics: the same for the merged catalog the views draw)
const MI = { info: null, rev: 0, timer: null, drawn: 0, pics: new Set(), shownPics: new Set(), wholePics: new Set() }
// a file's picture that is its own cover (not a frame): a film or a show shows it before a poster (catalog.js pictureOf)
const isCoverHere = (hh, i) => lib.isCover(hh, i)
// what is kept of reading a file (markstore.js): the catalog takes it in, and is built anew when it changes (RD.rev)
const readAt = (hh, i) => bookMarks.read({ b: hh, i })
// The library's own catalog: playback, edits, lookups and the peek queue use only this one.
function localCat () {
  const rev = lib.revision() + ':' + PL.rev + ':' + BI.rev + ':' + MI.rev + ':' + RD.rev
  if (catalogRev !== rev) {
    catalog = buildCatalog(lib.all(), { skip: claimSkip(), info: (id, pick) => BI.info?.get(id, pick), media: (kind, item) => shownInfo(MI.info?.get(kind, item), mediaOn()), cover: isCoverHere, read: readAt })
    catalogRev = rev
    MI.pics = lookedPictures(catalog)
  }
  return catalog
}
// What the views show: the library merged with other bridges' lists, through the filter (sources.js).
let shownCat = null
let shownRev = ''
// Nothing merged: the library's own, the same object. Its key leaves out quiet saves (progress while playing),
// which redraw nothing; the next navigation (route) takes them in.
function cat () {
  const m = merged()
  if (!m.origin) return localCat()
  const rev = SRC.key + ':' + PL.rev + ':' + BI.rev + ':' + MI.rev + ':' + RD.rev
  // looked-up records are drawn on merged items too (display only); only the library's own items are ever asked about
  if (shownRev !== rev) {
    shownCat = buildCatalog(m.entries, { skip: claimSkip(), info: (id, pick) => BI.info?.get(id, pick), media: (kind, item) => shownInfo(MI.info?.get(kind, item), mediaOn()), cover: isCoverHere, read: readAt, prefer: r => canAct(m.origin, r.h) })
    shownRev = rev
    MI.shownPics = lookedPictures(shownCat)
  }
  return shownCat
}
// Everything, whatever the scope switch shows: an item's page a chosen library hides still names the item, and a
// linked library's page draws its torrents as the films, shows, albums and books they are. Display only.
let wholeC = null
let wholeRev = ''
function wholeCat () {
  if (normalFilter(SRC.filter, R.list) === ALL) {
    // the views' own catalog is the whole one: nothing kept from a filtered visit may mark a picture (data-lk)
    if (wholeRev) { wholeRev = ''; wholeC = null; MI.wholePics = new Set() }
    return cat()
  }
  const rev = listsKey() + ':' + SRC.loud + ':' + SRC.seen + ':' + PL.rev + ':' + BI.rev + ':' + MI.rev + ':' + RD.rev
  if (wholeRev !== rev) {
    const m = mergeSources({ local: lib.all(), ...sourcesOf(), filter: ALL })
    wholeC = m.origin ? buildCatalog(m.entries, { skip: claimSkip(), info: (id, pick) => BI.info?.get(id, pick), media: (kind, item) => shownInfo(MI.info?.get(kind, item), mediaOn()), cover: isCoverHere, read: readAt, prefer: r => canAct(m.origin, r.h) }) : localCat()
    wholeRev = rev
    MI.wholePics = m.origin ? lookedPictures(wholeC) : MI.pics
  }
  return wholeC
}

/* ---- other bridges' lists in the library's views (sources.js) ---- */
// Memory only (rule 5): a remote entry is never handed to library.js, the peek queue, lookups or plugins,
// and the filter starts at ALL on every load. Opening a remote item adds it (adoptRemote, openFromRemote).
const SRC = { filter: ALL, rev: 0, merged: null, key: null, index: null, indexKey: null, remoteRev: 0, seen: 0, loud: 0, names: null, namesKey: null }
// what the library holds changes only with a change it announces (onChange); a quiet save (progress) changes no membership
lib.onChange(() => { SRC.loud++ })
const listingIds = new WeakMap()
let listingSeq = 0
const listingId = l => { if (!l) return 0; if (!listingIds.has(l)) listingIds.set(l, ++listingSeq); return listingIds.get(l) }
// every input of the merge, as one string: a list replaced, a state changed or a bridge gone changes it
const listsKey = () => listsSig(R.list, R.status, R.listings, listingId)
const sourcesSig = () => SRC.rev + '|' + SRC.filter + '|' + listsKey()
function merged () {
  const k = SRC.loud + ':' + SRC.seen + '|' + sourcesSig()
  if (SRC.key !== k) {
    const was = SRC.merged
    SRC.merged = mergeSources({ local: lib.all(), remotes: R.list, listings: R.listings, status: R.status, filter: SRC.filter })
    SRC.key = k
    if (!sameRemote(was?.remote, SRC.merged.remote)) SRC.remoteRev++ // the remote-only torrents changed (which, or what they read): their search index too
  }
  return SRC.merged
}
const remoteFilter = () => ![ALL, HERE].includes(normalFilter(SRC.filter, R.list))
const sourcesOf = () => ({ remotes: R.list, listings: R.listings, status: R.status })
/** For the navigation: the filter's choices. [{ id, name, short, state, count, active }] */
function librarySources () {
  return sourceList({ ...sourcesOf(), filter: SRC.filter, localCount: lib.all().length, has: hh => lib.has(hh) })
}
/** Show one source (ALL, HERE or a bridge's id); anything else is ALL. The scope switch and the collection
 * redraw in place (focus and scroll kept); chooseScope redraws the devices views itself. */
function setLibraryFilter (id) {
  SRC.filter = normalFilter(id, R.list)
  SRC.rev++
  renderScope()
  refreshSection(true)
}
// a torrent only another bridge has: nothing in the library to mark, edit, keep or share until it is added
const acts = hh => canAct(merged().origin, hh)
const remoteOnly = refs => !!refs?.length && !refs.some(r => acts(r.h))
const nameOf = hh => lib.get(hh)?.n || merged().byHash?.get(hh)?.n || ''
// Opening adds it, as the bridge's own page does: name, trackers and file list (openFromRemote).
function adoptRemote (hh) {
  if (lib.has(hh)) return
  const e = findRemote(hh, sourcesOf())
  if (e) openFromRemote(e)
}
function addRemote (refs) {
  const hs = [...new Set(refs.map(r => r.h))].filter(hh => !lib.has(hh))
  for (const hh of hs) adoptRemote(hh)
  toast(hs.length > 1 ? `Added ${plural(hs.length, 'torrent')} to the library` : 'Added to the library')
  meetsAdd()
}
// data-pad="no": bringing a linked library's item into this one is the owner's own press, never a remote's
const addButton = (refs, cls = 'btn sec') => h('button', { class: cls, type: 'button', data: { k: 'adopt', pad: 'no' }, onclick: () => addRemote(refs) }, 'add to library')
// the quiet word on a tile whose files are all on another bridge
function badgeFor (item) {
  const m = merged()
  if (!m.origin) return ''
  if (SRC.namesKey !== SRC.key) { SRC.names = new Map(R.list.map(x => [x.id, x.name])); SRC.namesKey = SRC.key }
  return badgeOf(itemOrigin(item, m.origin), SRC.names)
}
// search over the remote-only entries: an index of their own, rebuilt when the merge changes
function remoteHits (q) {
  const m = merged()
  if (!m.remote?.size) return []
  if (SRC.indexKey !== SRC.remoteRev) { SRC.index = createIndex(); for (const e of m.remote.values()) SRC.index.put(e); SRC.indexKey = SRC.remoteRev }
  return SRC.index.run(q, { disk: refMark, health: hh => healthScore(hh), ...booksNow() })
}
function renderTabs (r) {
  drawTabs(r)
  renderScope()
  // apps, devices and settings draw their own sub-pivots (renderSubnav with nothing given)
  if (!r || !SECTION_VIEWS.has(r.view)) renderSubnav(null)
}
// The pivots alone: Mote's six, then apps and devices (nav.js), however many plugin tabs and linked
// libraries there are. Settings is the link in the corner.
function drawTabs (r) {
  const on = pivotOf(r)
  const row = pivotRow({ tabs: PL.contrib.tabs })
  // redrawn in the background (plugins changed): a pivot that had the keyboard keeps it
  const had = document.activeElement?.closest?.('#tabs a')?.getAttribute('href')
  const kids = []
  for (const [i, p] of row.entries()) {
    if (p.group !== 'media' && row[i - 1]?.group === 'media') kids.push(h('span', { class: 'pdiv', 'aria-hidden': 'true' }))
    kids.push(h('a', { href: p.href, 'aria-current': on === p.id ? 'page' : null }, p.label))
  }
  $('#tabs').replaceChildren(...kids)
  const settings = $('#settings-link')
  if (SETTINGS_TABS.includes(r?.view)) settings.setAttribute('aria-current', 'page'); else settings.removeAttribute('aria-current')
  // on a narrow screen the pivots scroll sideways: keep the current one in sight
  const nav = $('#tabs')
  if (had) [...nav.querySelectorAll('a')].find(a => a.getAttribute('href') === had)?.focus({ preventScroll: true })
  reveal(nav, nav.querySelector('[aria-current]'))
  markTabEdges()
}
// On a narrow screen the pivots and a section's tabs run off the edge: the side with more fades out
// (TAB_FADE, style.css .more-*), a mouse wheel moves them, since the scrollbar is hidden, and the
// current or focused one is brought clear of the fade (revealBy in format.js).
const TAB_FADE = 56
// what scrolls: the pivots themselves; under them only the tabs (.stabs), so the sort select stays in sight
const tabRows = () => [$('#tabs'), $('#subnav .stabs')].filter(Boolean)
function reveal (row, item) {
  if (!row || !item) return
  const strip = row.matches('.stabs')
  if (strip) noteStrip(row) // a wheel or swipe before this is still the user's
  const d = revealBy(item.getBoundingClientRect(), row.getBoundingClientRect(), TAB_FADE)
  if (d) row.scrollLeft += d
  if (strip) STRIP.mine = row.scrollLeft
}
// The section's tab strip as last drawn (stripStart in format.js): which strip, its selected tab, where it
// stood, whether the user moved it since that tab was selected. mine: where the page itself last put it, so
// any other position at the next redraw was the user's (a swipe, the wheel, a keyboard scroll).
const STRIP = { key: null, sel: null, left: 0, touched: false, mine: 0, restoring: false, draws: 0 }
function noteStrip (row) {
  if (!row) return
  STRIP.left = row.scrollLeft
  if (userMoved(row.scrollLeft, STRIP.mine, row.scrollWidth - row.clientWidth)) STRIP.touched = true
}
// no strip drawn: the next one arrives afresh (stripStart)
function forgetStrip () {
  Object.assign(STRIP, { key: null, sel: null, left: 0, touched: false, mine: 0 })
}
function markTabEdges () {
  for (const nav of tabRows()) { const e = scrollEdges(nav); nav.classList.toggle('more-l', e.left); nav.classList.toggle('more-r', e.right) }
}
addEventListener('resize', () => {
  markTabEdges()
  // a resize moves the strip by itself (a wider window clamps it, a narrower one may snap it to a tab again): where
  // it stands now is the page's place, not the user's (a touch made before it was noted at the last redraw)
  const row = $('#subnav .stabs')
  if (row) STRIP.mine = STRIP.left = row.scrollLeft
}, { passive: true })
for (const nav of [$('#tabs'), $('#subnav')]) {
  // scroll does not bubble: caught on the way down, since #subnav's tab strip is drawn anew each time
  nav.addEventListener('scroll', markTabEdges, { passive: true, capture: true })
  nav.addEventListener('wheel', ev => {
    const row = ev.target.closest?.('#tabs, .stabs')
    const d = row ? sidewaysWheel(ev, row) : 0
    if (d) { ev.preventDefault(); row.scrollLeft += d }
  })
  // a tab reached by Tab or the arrow keys comes clear of the fade, not just to the very edge; never on a
  // press, where the row moving between mousedown and mouseup would lose the click
  nav.addEventListener('focusin', ev => {
    const row = ev.target.closest?.('#tabs, .stabs')
    if (row && !STRIP.restoring && ev.target.matches('a:focus-visible')) reveal(row, ev.target)
  })
}

// Sub-pivots under the pivots, plus an optional sort <select> on the right. With neither, the view's own
// (apps, devices, settings: nav.js subnavFor) or none.
function renderSubnav (links, sort) {
  const nav = $('#subnav')
  const own = !links && !sort ? subnavFor(pageRoute(), { tabs: PL.contrib.tabs, bridge: engine.mode === 'bridge', nearbyKnown: nearbyKnown() }) : null
  if (own) links = own.links
  nav.classList.toggle('ctx', !!own)
  nav.setAttribute('aria-label', own?.label || 'In this section')
  STRIP.draws++
  noteStrip(nav.querySelector('.stabs'))
  if (!links && !sort) { forgetStrip(); nav.hidden = true; nav.replaceChildren(); return }
  nav.hidden = false
  // drawn again while a tab had the keyboard (a list refreshed): it keeps it
  // (by stripSel: the tab pressed in a sorted list comes back without the sort)
  const had = stripSel(document.activeElement?.closest?.('#subnav a')?.getAttribute('href'))
  nav.replaceChildren(...[
    links?.length && h('div', { class: 'stabs' }, links.map(l => h('a', { href: l.href, title: l.title || null, 'aria-current': l.on ? 'page' : null }, l.label))),
    sort && h('select', { 'aria-label': 'Sort by', onchange: ev => { location.hash = sort.href(ev.target.value) } },
      sort.options.map(o => h('option', { value: o, selected: o === sort.value }, SORT_LABEL[o])))
  ].filter(Boolean))
  const row = nav.querySelector('.stabs')
  const kept = had && [...nav.querySelectorAll('a')].find(a => stripSel(a.getAttribute('href')) === had)
  if (row) {
    // where the old strip stood, unless this is another strip or another tab was selected (stripStart)
    const now = { key: stripKey(links.map(l => l.href)), sel: stripSel(links.find(l => l.on)?.href) }
    const plan = stripStart(STRIP, now)
    row.scrollLeft = plan.left
    Object.assign(STRIP, now, { touched: plan.touched })
    // the focus comes back without the page or the strip jumping (focusin would bring it clear of the fade)
    if (kept) { STRIP.restoring = true; kept.focus({ preventScroll: true }); STRIP.restoring = false }
    // a new selection is what comes into sight; otherwise the tab with the keyboard, if it is out of sight
    const item = stripTarget(plan, kept, row.querySelector('[aria-current]'))
    const d = item ? stripMove(plan, item.getBoundingClientRect(), row.getBoundingClientRect(), TAB_FADE) : 0
    if (d) row.scrollLeft += d
    STRIP.mine = STRIP.left = row.scrollLeft
  } else { forgetStrip(); kept?.focus({ preventScroll: true }) }
  markTabEdges()
}

// Arrow keys, Home and End move along the pivots and the sub-pivots (links in a <nav>: Tab still walks them).
for (const row of [$('#tabs'), $('#subnav')]) {
  row.addEventListener('keydown', ev => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return
    const links = [...row.querySelectorAll('a[href]')]
    const at = links.indexOf(document.activeElement)
    const to = at < 0 ? null : rovingIndex(ev.key, at, links.length)
    if (to == null) return
    ev.preventDefault()
    links[to].focus()
  })
}

/* ---- the library scope switch beside the wordmark: which libraries the collection shows (nav.js) ---- */
const scopeBtn = $('#scope')
const scopeMenu = $('#scope-menu')
const scopeOpen = () => !scopeMenu.hidden
function renderScope () {
  const m = scopeModel(librarySources())
  // files, the disk, apps and settings show no collection: the switch is not drawn there (nav.js scopeApplies)
  scopeBtn.hidden = m.hidden || !scopeApplies(pageRoute().view)
  if (scopeBtn.hidden) { closeScope(false); return }
  scopeBtn.classList.toggle('on', m.filtered)
  scopeBtn.setAttribute('aria-label', 'Showing: ' + m.label)
  scopeBtn.replaceChildren(h('span', { class: 'scope-sep', 'aria-hidden': 'true' }, '·'), h('span', { class: 'scope-name' }, m.label), h('span', { class: 'scope-caret', 'aria-hidden': 'true' }, '▾'))
  // redrawn while open (a library's state changed): the item that had the keyboard keeps it
  const had = scopeOpen() ? document.activeElement?.dataset?.id : null
  const item = o => h('button', {
    type: 'button', role: 'menuitemradio', class: 'scope-item', tabindex: '-1', data: { id: o.id },
    'aria-checked': o.checked ? 'true' : 'false', 'aria-disabled': o.disabled ? 'true' : null,
    onclick: () => { if (!o.disabled) chooseScope(o.id) }
  },
  h('span', { class: 'scope-check', 'aria-hidden': 'true' }, o.checked && icon('check')),
  h('span', { class: 'dot ' + o.dot, 'aria-hidden': 'true' }),
  h('span', { class: 'scope-iname' }, o.name),
  h('span', { class: 'scope-state' }, o.stateText))
  // everywhere and this device first, then the libraries under a rule: a library may be named anything
  scopeMenu.replaceChildren(...m.options.filter(o => o.builtin).map(item),
    h('div', { class: 'scope-rule', role: 'separator' }), h('div', { class: 'scope-group', 'aria-hidden': 'true' }, 'libraries'),
    ...m.options.filter(o => !o.builtin).map(item),
    // past MERGE_LIMITS (sources.js) the merged collection leaves some of the libraries' torrents out
    // (replaceChildren draws false as text: only a node goes in)
    ...(merged().truncated ? [h('p', { class: 'scope-note' }, 'Some left out: the libraries list more than this page shows at once.')] : []))
  if (had) scopeItems().find(b => b.dataset.id === had)?.focus()
}
const scopeItems = () => [...scopeMenu.querySelectorAll('[role=menuitemradio]')]
function openScope () {
  if (scopeBtn.hidden) return
  renderScope()
  scopeMenu.hidden = false
  // the menu scrolls inside what is left of the screen below where it starts (style.css .scope-menu)
  scopeMenu.style.setProperty('--menu-top', Math.round(scopeMenu.getBoundingClientRect().top) + 'px')
  scopeBtn.setAttribute('aria-expanded', 'true')
  const items = scopeItems()
  ;(items.find(b => b.getAttribute('aria-checked') === 'true') || items[0])?.focus()
}
function closeScope (refocus = true) {
  if (!scopeOpen()) return
  scopeMenu.hidden = true
  scopeBtn.setAttribute('aria-expanded', 'false')
  if (refocus && !scopeBtn.hidden) scopeBtn.focus()
}
// home: from a device's tile or page, the collection is where the choice shows. Going home with pushState
// (no hashchange) leaves setLibraryFilter's draw as the only one.
function chooseScope (id, { home = false } = {}) {
  const said = scopeNotice(librarySources(), id, home ? 'home' : pageRoute().view)
  closeScope(!home)
  if (home && pageRoute().view !== 'home') {
    history.pushState(stampNav(null, ++NAV.depth), '', location.pathname + location.search + href.home())
    PL.host?.emit('route', { view: 'home' })
    if (RM.at.visit(location.hash).layer) shutRemote()
    if (RD.at.visit(location.hash).layer) shutReader()
  }
  setLibraryFilter(id)
  // the devices views mark the library shown: redrawn in place
  const v = pageRoute().view
  if (v === 'bridges') showBridges({ quiet: true }); else if (v === 'on') showRemote({ quiet: true })
  // arrived home from a device: start at the top, with the keyboard on the collection (refreshSection kept the
  // device page's scroll and its focus, which the redraw removed)
  if (home) { scrollTo(0, 0); view.focus({ preventScroll: true }) }
  if (said.toast) toast(said.text); else say(said.text)
}
scopeBtn.addEventListener('click', () => scopeOpen() ? closeScope() : openScope())
scopeBtn.addEventListener('keydown', ev => { if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); openScope() } })
scopeMenu.addEventListener('keydown', ev => {
  if (ev.key === 'Tab') { closeScope(false); return }
  const items = scopeItems()
  const to = rovingIndex(ev.key, items.indexOf(document.activeElement), items.length, { vertical: true })
  if (to == null) return
  ev.preventDefault()
  items[to].focus()
})
document.addEventListener('pointerdown', ev => { if (scopeOpen() && !ev.target.closest?.('.scope-wrap')) closeScope(false) })
$('.scope-wrap').addEventListener('focusout', ev => { if (menuClosesOnFocusOut(scopeOpen(), $('.scope-wrap').contains(ev.relatedTarget))) closeScope(false) })

function showSection (r, { quiet = false } = {}) {
  if (!quiet) {
    S.cur = null; V.hash = null
    S.from = S.fromKey = null // arrived here some other way than closing the theater
    closeTheater(false)
    gc()
  }
  renderTabs(r)
  // the strip is not cleared first: the view draws it again (listNav, filesNav, seasons) while the tab that had
  // the keyboard is still there to find; a view without one clears it below
  const draws = STRIP.draws
  const items = lib.all()
  const c = cat()
  let kids
  cornersReset()
  S.next = [] // a title's page names its own (movieView, showView)
  switch (r.view) {
    case 'movies': kids = moviesView(c, r.query); break
    case 'movie': kids = movieView(c, r.id); break
    case 'collection': kids = collectionView(c, r.id); break
    case 'shows': kids = showsView(c, r.query); break
    case 'show': kids = showView(c, r.id, r.season); break
    case 'music': kids = musicView(c, r.query); break
    case 'artist': kids = artistView(c, r.id); break
    case 'album': kids = albumView(c, r.id); break
    case 'playlist': kids = playlistView(r.id); break
    case 'audiobooks': kids = booksView(c, r.query); break
    case 'book': kids = bookView(c, r.id); break
    case 'files': kids = filesView(items); break
    case 'disk': kids = diskView(); break
    case 'about': kids = frontView(true); break
    default: kids = greetHome(() => homeView(c, items))
  }
  if (STRIP.draws === draws) renderSubnav(null)
  view.replaceChildren(...kids.filter(Boolean))
  followChoice()
  watchTiles()
  const pivot = pivotOf(r)
  const name = view.querySelector('h1')?.textContent || (pivot === 'home' ? '' : pivot)
  document.title = name ? name + ' · Mote' : 'Mote'
  markNowPlaying()
  if (wantFocusKey) { const el = byFocusKey(wantFocusKey); wantFocusKey = null; if (el) el.focus() }
  setTimeout(updateViewing) // a title's page opened or left: its next rides the lease at once
}
const rerender = () => route()

// Re-render the open catalog screen when the library changes underneath it (tags arriving, a
// thumbnail, a finished episode), keeping keyboard focus on the same control. Never while the
// theater or a dialog is open: that would pull the page out from under them.
let refreshTimer = null
lib.onChange(() => { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => {
  refreshSection()
  if (S.kept && !isSong(S.kept.order.now.h, S.kept.order.now.i)) dropKept(); else { drawModes(); coverCame(); if (PV.on) drawView() } // it was filed as something else
}, 300) }) // a song added can give next something to go to
function refreshSection (force = false) {
  findSoon()
  if (LV.held) return // a playlist's row is being moved: drawn when it is let go (dropRow)
  if (force) clearTimeout(refreshTimer)
  const r = pageRoute()
  if (!REFRESH_VIEWS.has(r.view) || !theater.hidden || !$('#modal').hidden || S.cur) return
  const fk = focusKeyOf(document.activeElement)
  const y = scrollY
  showSection(r, { quiet: true })
  scrollTo(0, y)
  if (fk) byFocusKey(fk)?.focus({ preventScroll: true })
  // a control that left the page for a while (a lookup's line while it is looked up) takes focus back when it returns,
  // unless the user went somewhere else meanwhile
  else if (followFocus && Date.now() < followFocus.until && (document.activeElement === document.body || document.activeElement === view)) {
    const el = byFocusKey(followFocus.k)
    if (el) { el.focus({ preventScroll: true }); followFocus = null }
  }
}
let followFocus = null // { k: a focus key, until }
// Controls in catalog screens carry data-k; links are found again by their href.
const focusKeyOf = el => el && view.contains(el) && el !== qInput ? (el.dataset?.k ? 'k:' + el.dataset.k : el.getAttribute?.('href') ? 'href:' + el.getAttribute('href') : null) : null
function byFocusKey (fk) {
  const at = fk.indexOf(':')
  const v = CSS.escape(fk.slice(at + 1))
  const el = view.querySelector(fk.slice(0, at) === 'k' ? `[data-k="${v}"]` : `[href="${v}"]`)
  // the disk line's link went with what it was for
  if (!el && /^k:disk:\d+$/.test(fk) && DISK.line?.acts && DISK.line.el.isConnected) return lineFocus(DISK.line, { at: +fk.slice(7) })
  // a tile's corner is there only while it has something to say or the focus is on its tile
  const e = el ? null : DK.ids.get(fk.slice(at + 1))
  if (!e?.el.isConnected) return el
  focusCorner(e, 'corner')
  return document.activeElement
}
let wantFocusKey = null // set when the theater returns to a catalog screen

const soundMark = () => h('span', { class: 'eq', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'))
function markNowPlaying () {
  followLists()
  keepMusic()
  if (QP) drawQueue()
  const k = S.play ? key(S.play.hash, S.play.idx) : null
  // a playlist may hold a song twice: of its own order, only the row that plays
  const r = pageRoute()
  const row = r.view === 'playlist' && S.order?.ctx === LIST_CTX + r.id && !S.order.now.q ? S.order.now.id : null
  for (const el of view.querySelectorAll('[data-ref]')) {
    const now = el.classList.toggle('now', el.dataset.ref === k && (!row || el.dataset.entry === row))
    songMark(el, now, soundMark)
  }
  for (const el of view.querySelectorAll('[data-mark]')) el.classList.toggle('now', !!k && el.dataset.book === dk?.book?.b.id && +el.dataset.mark === dk.mark)
}

// Videos open in the theater through the torrent route; S.from brings the user back here.
function playRef (ref, { fromStart = false, order } = {}) {
  adoptRemote(ref.h) // from another bridge's list: playing adds it to the library first
  const f = lib.get(ref.h)?.files?.[ref.i]
  if (fromStart) S.start.set(key(ref.h, ref.i), 0)
  started(ref.h, ref.i)
  if (f?.m.kind === 'audio') return openFile(ref.h, ref.i, order)
  rememberOrigin()
  location.hash = href.torrent(ref.h, ref.i)
}
function rememberOrigin () {
  S.fromFind = FL.find.open
  if (S.fromFind) { S.from = pageHash(); S.fromKey = null; return }
  if (!REFRESH_VIEWS.has(pageRoute().view)) return
  S.from = pageHash()
  S.fromKey = focusKeyOf(document.activeElement)
}

function openForm () {
  return h('form', { class: 'omni', data: { pad: 'no' }, onsubmit: e => { e.preventDefault(); const i = e.target.q; const v = i.value; i.value = ''; openInput(v) } },
    h('input', { name: 'q', id: 'open-q', data: { k: 'open-q' }, placeholder: 'Magnet link or info-hash', 'aria-label': 'Magnet link or info-hash', autocomplete: 'off', spellcheck: 'false' }),
    h('button', { class: 'btn', type: 'submit' }, 'open'))
}
const chooseFile = () => $('#file-input').click()
const heading = (label, n, more) => h('div', { class: 'sec-h' }, h('h2', {}, label), n > 0 && h('span', { class: 'n' }, n), more)
const empty = text => h('p', { class: 'empty' }, text)
// data-pad-group: a remote's memory of a shelf is by its name, so a shelf that comes or goes above it changes nothing
const shelf = (label, kids, { more, sq, shape = sq ? 'sq' : 'wide' } = {}) => h('section', { class: 'shelf' }, heading(label, 0, more), h('div', { class: 'grid' + shapeClass(shape), data: { padGroup: 'shelf:' + label } }, kids))

// A catalog tile. Without art the title is drawn inside the tile and the caption is for screen
// readers only, as on the files tiles.
// disk: 'kept' | 'cached' | null, from the bridge (the file plays with no peers)
// shape: 'poster' (films and shows, 2:3), 'sq' (music, books) or 'wide' (16:9); sq: true is 'sq' (format.js tileShape)
// A film, show, album or book without a picture gets a cover drawn from its title (format.js madeCover), so a grid
// mixing them with posters looks meant: nothing is fetched or stored for it.
function madeArt (title, seed, year) {
  const c = madeCover(title, { seed, year })
  return {
    style: { backgroundImage: c.bg, backgroundColor: '' },
    kids: [h('span', { class: 'gm', 'aria-hidden': 'true', style: { color: c.ink } }, c.mark),
      c.year && h('span', { class: 'gy', 'aria-hidden': 'true' }, c.year),
      h('span', { class: 'gt s-' + c.size, dir: 'auto', 'aria-hidden': 'true' }, title)]
  }
}
// The picture of a tile (cls 'art') or of an item's page (cls 'dart'): its own, else a made cover where the shape
// takes one. -> { art: props for the element, made: madeArt() | false }
// up: the cover of a book to read, upright and whole on a ground of its own, in the square its tile has
function coverArt ({ th, own, seed, title, year, shape, up = false, cls = 'art' }) {
  const art = artProps(th, seed, own)
  // a picture key already read that holds nothing is drawn as if there were no picture
  const gone = !!th && !th.startsWith('data:') && !posterBackground(th) && lib.cachedThumb(th) === null
  if (up && th && !gone) return { art: { class: cls + ' up' }, made: { kids: [h('span', { class: 'upc', ...art })] } }
  const made = wantsMadeCover(shape, gone ? null : th) && madeArt(title, seed, year)
  if (made) { art.style = { ...art.style, ...made.style }; art.class = cls + ' gen' }
  // a picture still to be read: if it cannot be (fillArt), it gets a made cover after all
  if (art.data?.th && wantsMadeCover(shape)) art.data = { ...art.data, mt: title, ms: String(seed ?? ''), my: year ? String(year) : '' }
  return { art, made }
}
// An item's page: its picture as its tile has it (a film's or a show's 16:9, an album's or a book's square)
function dartOf ({ th, own, seed, title, year, kind, up = false }) {
  const sq = kind === 'album' || kind === 'book'
  const { art, made } = coverArt({ th, own, seed, title, year, shape: tileShape(kind), up, cls: sq ? 'dart sq' : 'dart' })
  return h('div', { class: sq ? 'dart sq' : 'dart', ...art }, made && made.kids)
}
// caption: the line under the tile, when it is not the title (a linked library's torrent name)
function mediaTile ({ link, title, caption = title, sub, th, own, seed, year, sq, shape = sq ? 'sq' : 'wide', progress, unwatched, k, onclick, disk, here = !!disk, ph, badge, said, hh, need, src = null, corner = null, up = false, forms = null }) {
  // stream health at the right end of the line under it: never for what is on disk (it keeps the disk mark; a show or
  // an album shows none, here says its first part is on disk all the same)
  const mark = hh && healthMark(hh, { need, onDisk: here })
  if (ph && !acts(ph)) ph = null // only the library's torrents are read inside (peek)
  const { art, made } = coverArt({ th, own, seed, title, year, shape, up })
  if (!th && ph) art.data = { ...art.data, ph } // no picture yet: on screen, it is read first (peek)
  // with the bridge's controls the corner says what is on disk, and is the way to warm and keep
  if (corner && controls() === 'controls') disk = null
  const el = h('div', { class: 'tile' + shapeClass(shape) },
    h('a', { href: link, data: { k: k || link }, onclick },
      h('div', { class: 'art', ...art },
        made ? made.kids : !th && h('span', { class: 'tt', 'aria-hidden': 'true' }, caption),
        badge && h('span', { class: 'badge' }, badge),
        disk && h('span', { class: 'badge disk ' + disk, 'aria-hidden': 'true' }, MARK_LABEL[disk]),
        unwatched && h('span', { class: 'unw', title: 'Unwatched' }),
        forms && formMarks(forms),
        progress != null && h('span', { class: 'prog', 'aria-hidden': 'true' }, h('i', { style: { width: Math.min(100, Math.max(2, progress * 100)).toFixed(1) + '%' } }))),
      h('div', { class: th || made ? 't' : 't vh', dir: 'auto' }, caption, said && h('span', { class: 'sr' }, ', ' + said), unwatched && h('span', { class: 'sr' }, ', unwatched'), disk && h('span', { class: 'sr' }, ', ' + MARK_LABEL[disk])),
      tileLine(sub, mark, src && srcOf(src, true))))
  return corner ? withCorner(el, { k: k || link, name: title, ...corner }) : el
}
// which forms a book has, in the corner of its picture; the tile's own words say it to who does not see it
const formMarks = f => h('span', { class: 'forms', title: formWords({ forms: f }), 'aria-hidden': 'true' }, f.read && icon('read'), f.listen && icon('listen'))
// the line under a tile; with a stream-health glyph at its right end (its slot is kept while it is checked)
const tileLine = (sub, mark, from) => mark || from ? h('div', { class: 's hs' }, h('span', { class: 'st' }, sub), from, mark) : sub && h('div', { class: 's' }, sub)
const firstPart = item => item.versions?.[0]?.parts?.[0] ?? item.texts?.[0]?.ref
const hashOf = item => item.refs?.[0]?.h || firstPart(item)?.h
const itemMark = item => { const r = firstPart(item); return r ? refMark(r.h, r.i) : null }
// a show's or an album's files of the torrent its glyph is for are all on this device: no stream health for it
const allHere = item => { const hh = hashOf(item); const rs = (item.refs || []).filter(r => r.h === hh); return rs.length > 0 && rs.every(r => !!refMark(r.h, r.i)) }
// what one version of a film or a book needs to play (stream health), from its size and running time
const versionNeed = v => v ? needFor({ kind: 'video', size: v.size, dur: v.dur }) : 0
const movieTile = mv => mediaTile({ link: href.movie(mv.id), shape: 'poster', title: mv.title, year: tileYear(mv), sub: [movieTileLine(mv), mv.edition, badgeFor(mv)].filter(Boolean).join(' · '), th: mv.th, own: mv.ownTh, seed: mv.id, unwatched: !mv.watched, disk: itemMark(mv), src: hashesOf(mv), ph: hashOf(mv), hh: markHash(mv), need: versionNeed(mv.versions?.[0]), corner: itemCorner(mv, 'movie', { rs: mv.versions?.[0]?.parts, version: versionWord(mv.versions?.[0]) }) })
const showTile = s => mediaTile({ link: href.show(s.id), shape: 'poster', title: s.title, year: tileYear(s), sub: [showTileLine(s) + (s.counts.unwatched && !s.watched ? ` · ${s.counts.unwatched} unwatched` : ''), badgeFor(s)].filter(Boolean).join(' · '), th: s.th, own: s.ownTh, seed: s.id, src: hashesOf(s), ph: hashOf(s), hh: hashOf(s), here: allHere(s), corner: itemCorner(s, 'show', { noun: 'episode' }) })
const albumTile = (al, sq = true) => mediaTile({ link: href.album(al.artistId, al.id), title: al.title, year: al.year, sub: [al.artist, al.year, badgeFor(al)].filter(Boolean).join(' · '), th: al.th, seed: al.id, sq, src: hashesOf(al), ph: hashOf(al), hh: hashOf(al), here: allHere(al), corner: itemCorner(al, 'album', { noun: 'track' }) })
const artistTile = a => mediaTile({ link: href.artist(a.id), title: a.name, sub: plural(a.albums.length, 'album'), th: a.th, seed: a.id, sq: true, src: a.albums.flatMap(hashesOf) })
const bookTile = (b, sq = true) => mediaTile({ link: href.book(b.id), title: b.title, sub: [bookTileLine(b), badgeFor(b)].filter(Boolean).join(' · '), th: b.th, up: b.up, forms: b.forms, said: formWords(b), seed: b.id, sq, progress: farShare(b), disk: itemMark(b), src: hashesOf({ refs: bookRefs(b) }), ph: hashOf(b), hh: hashOf(b), corner: itemCorner(b, 'book', { rs: [...b.versions[0]?.parts ?? [], ...(b.texts ?? []).slice(0, 1).map(t => t.ref)] }) })

/* ---- home ---- */

function homeView (c, items) {
  const notice = noticeFor('home')
  if (notice === 'looking' && !engine.supported() && !HOST) return [noBridge(), doorBox()].filter(Boolean)
  const iosInstall = installState() === 'ios' && INSTALL_TEXT.ios
  // without the bridge a library stays what home shows, under one line
  const quiet = notice === 'looking'
    ? [noBridge(), doorBox()].filter(Boolean)
    : notice === 'banner' || notice === 'required'
      ? [h('p', { class: 'notice bridgebar wide' }, NOTICE_TEXT[notice], ' ', getBridge(), notice === 'banner' && [' · ', withoutBridge()]), doorBox()].filter(Boolean)
      : (notice === 'ios' || iosInstall) && h('p', { class: 'quietline' }, [notice === 'ios' && NOTICE_TEXT.ios, iosInstall].filter(Boolean).join(' '))
  const front = frontView(false, quiet)
  if (front) return front
  // continue and recently played: the library's own (the next episode is never one only another bridge has),
  // none while a bridge's library alone is shown
  const own = remoteFilter() ? null : localCat()
  const deck = own ? onDeck(own) : []
  const added = recentlyAdded(c, 12)
  const played = own ? recentlyPlayed(own, 8, deck) : []
  const out = [
    deck.length > 0 && shelf('continue', deck.map(x => deckTile(x)), { shape: gridShape(deck.map(x => tileShape(x.kind))) }),
    added.length > 0 && shelf('recently added', added.map(x => x.kind === 'movie' ? movieTile(x) : x.kind === 'show' ? showTile(x) : x.kind === 'book' ? bookTile(x) : albumTile(x)), { shape: gridShape(added.map(x => tileShape(x.kind))) }),
    played.length > 0 && playedShelf(played)
  ].filter(Boolean)
  // Nothing from the catalog yet (file lists still arriving, or no media): list the torrents.
  if (!out.length && remoteFilter()) out.push(empty('Nothing to show from that bridge.'))
  if (!out.length && items.length) {
    const recent = items.slice(0, 12)
    out.push(shelf('recent', recent.map(tile), { more: items.length > recent.length && h('a', { class: 'link more', href: href.list('files') }, 'all files') }))
  }
  // nothing here, and the linked libraries list nothing the collection shows (a PDF): the way in
  if (!out.length) return drawFront(BOX_ONLY, quiet)
  return quiet ? [quiet, ...out].flat() : out
}

// albums last played, and now shows and films too: posters and squares in the poster columns (format.js gridShape)
function playedShelf (played) {
  return shelf('recently played', played.map(x => x.kind === 'show' ? showTile(x) : x.kind === 'movie' ? movieTile(x) : albumTile(x)), { shape: gridShape(played.map(x => tileShape(x.kind))) })
}

function deckTile (x, { sq = false } = {}) {
  const shape = sq ? 'sq' : tileShape(x.kind)
  const book = x.kind === 'book'
  const title = x.show ? x.show.title : x.item.title
  const f = lib.get(x.ref.h)?.files?.[x.ref.i]
  // what the tile goes on with: that episode, not the show; the version it was watched in
  const read = x.form === 'read' && x.item.texts.find(t => t.ref.h === x.ref.h && t.ref.i === x.ref.i)
  const v = read ? { parts: [read.ref] } : book ? x.item.versions[0] : versionFor(x.item, x.ref)
  const corner = { ...itemCorner(read ? { versions: [], texts: [read] } : { versions: [v] }, x.kind === 'book' ? 'book' : 'movie', { rs: v.parts, version: book ? '' : versionWord(v) }), name: x.show ? title + ', ' + episodeCode(x.item) : title }
  return mediaTile({
    // a book that was read opens where it was left
    link: read ? href.read(x.ref.h, x.ref.i) : book ? href.book(x.item.id) : href.torrent(x.ref.h, x.ref.i),
    k: 'deck:' + key(x.ref.h, x.ref.i),
    // a book plays in the dock, right here; its link still opens the book in a new tab
    onclick: read ? null : book ? ev => { if (ev.ctrlKey || ev.metaKey || ev.shiftKey) return; ev.preventDefault(); playBook(x.item) } : rememberOrigin,
    title,
    sub: deckLine(x, read && !x.next ? bookFacts(read) : null),
    th: book && x.item.forms.read ? x.item.th : deckPicture({ file: f?.th, item: x.item, show: x.show }),
    up: book && x.item.up,
    forms: book ? x.item.forms : null,
    said: book ? formWords(x.item) : null,
    own: f?.th || x.item.ownTh || x.show?.ownTh,
    seed: title,
    shape,
    progress: book ? x.next ? null : x.done : x.d > 0 && !x.next ? x.t / x.d : null,
    disk: refMark(x.ref.h, x.ref.i),
    src: [x.ref.h],
    corner
  })
}

/* ---- search: a layer over the page one is on (searchlayer.js says and draws, works.js and rank.js make the list) ---- */

const qInput = $('#q')
// Only what is typed here may go out in a network's search: neither an address nor a remote's text (its event is the page's own).
const TYPED = createTyped()
// n: the page of one network's find, in the layer; off: sources switched off for this search; seq: the order the answers came in;
// opener, openerKey: what had the focus; left, back: a search another page took the place of, and may come back; none of it is stored
// job: what a press is opening, doing: what it says meanwhile; added: what was put into the library from here, so that it stays in its card; old: when its plugins' answers go, next: the list is drawn after the key
qInput.title = HINT
const FL = { find: createFind(), n: null, off: new Set(), seq: 0, opener: null, openerKey: null, left: null, back: null, rest: 0, late: 0, soon: 0, look: 0, sheet: null, sheetShut: null, info: null, looked: new Map(), asked: new Set(), shown: null, sent: null, job: 0, auto: null, old: 0, next: 0, book: null, doing: new Map(), added: new Set(), over: 0 }
const FIND_PHONE = matchMedia('(max-width: 900px)') // the pane is a sheet (style.css .find)
const SCOPE_OF = { movies: 'kind:film', movie: 'kind:film', collection: 'kind:film', shows: 'kind:show', show: 'kind:show', music: 'kind:music', artist: 'kind:music', album: 'kind:music', audiobooks: 'kind:book', book: 'kind:book' }
/** What is on screen: the search while it is open, else the page's own view. */
const viewNow = () => FL.find.open ? 'search' : pageRoute().view
const findMotes = () => R.list.map(r => ({ id: r.id, name: r.name || 'a Mote' }))
/** The words that go out: what was typed, also what the page takes for a filter, but never a linked Mote's name. null: no search is open. */
const wordsNow = () => FL.find.open ? outgoing(FL.find.text, findMotes()) : null

qInput.addEventListener('focus', ev => openFind({ from: ev.relatedTarget }))
qInput.addEventListener('input', ev => {
  if (ev.isTrusted) TYPED.said(qInput.value)
  const link = linkIn(qInput.value)
  if (link) {
    // a network is asked by itself for what the owner typed, once it stands still (netsearch.js); never for a link
    FIND.typed(null)
    // pasted: opened at once. Typed: Enter opens it, since more of it may follow
    const typed = !ev.inputType || (ev.inputType === 'insertText' && !(ev.data?.length > 1)) || ev.inputType.startsWith('delete')
    if (!typed) { closeFind(); openLink(link) }
    return
  }
  openFind()
  typeFind(qInput.value)
  FIND.typed(ev.isTrusted ? wordsNow() : null)
})
qInput.addEventListener('keydown', ev => {
  if (ev.key !== 'Enter') return
  const v = qInput.value.trim()
  const link = linkIn(v)
  if (link) { ev.preventDefault(); closeFind(); openLink(link); return }
  if (/^magnet:/i.test(v) || /^[0-9a-f]{40}$/i.test(v) || /^[a-z2-7]{32}$/i.test(v)) {
    ev.preventDefault(); closeFind()
    // openInput takes a hex hash bare; a base32 one goes through the magnet parser
    openInput(/^[a-z2-7]{32}$/i.test(v) ? 'magnet:?xt=urn:btih:' + v : v)
    return
  }
  ev.preventDefault() // the tile that gets the focus is not pressed by the same key
  if (!v || ev.repeat) return
  if (ev.isTrusted) TYPED.said(qInput.value)
  // everybody was asked for these words already: on to the results, where Enter plays
  const went = !findAsks().some(s => s.state === 'idle') && FL.sent === wordsNow()
  searchNow(v)
  // sent by the owner: a plugin's networks are asked at once
  if (ev.isTrusted) FIND.want(wordsNow())
  if (went) stepFind('ArrowDown')
})
$('#qx').onclick = () => closeFind()
// Enter's search, without the magnet and info-hash shortcut (a remote's Enter in the box comes here only)
function searchNow (v) {
  const link = linkIn(v)
  // a network's own link only shows its card, whose presses a remote is refused
  if (link?.value?.startsWith?.('#l=')) { closeFind(); openLink(link); return }
  if (link) { closeFind(); toast('That is a Mote link, not a search. Open it on this device.', 'bad'); return }
  openFind({ text: v })
  askPlugins()
}
// A search the owner pressed for: one from today, or the title that was meant
function meanFind (text) {
  if (!padPresses) TYPED.said(text)
  qInput.value = text
  searchNow(text)
  if (!padPresses) { FIND.want(wordsNow()); qInput.focus({ preventScroll: true }) }
}

/** Opens the layer, or changes what an open one searches for. was: a search to come back to. */
function openFind ({ text = null, from = null, n = null, was = null } = {}) {
  if (!FL.find.open) {
    closeChoice(false); if (scopeOpen()) closeScope(false)
    FL.opener = from && from !== qInput && from !== document.body ? from : null
    FL.openerKey = focusKeyOf(FL.opener)
    if (was) { FL.opener = was.opener; FL.openerKey = was.openerKey }
    FL.book = null
    FL.off = new Set(was?.off); FL.back = null; FL.sent = null; FL.shown = null
    if (was) FL.find.restore(was.state); else FL.find.start({ text: text ?? qInput.value, scope: SCOPE_OF[pageRoute().view] || null })
    if (was) text = was.state.text
    PL.host?.release() // the plugins section held them back; the search asks them
    document.body.classList.add('finding'); fitRemote() // the page behind it is out of reach
    FINDV.veil.hidden = FINDV.el.hidden = $('#qx').hidden = false
    placeFind()
    LAYERS.open(backFind)
    FL.n = n
    if (text == null || was) { TYPED.shows(FL.find.text); drawFind() }
    if (was) {
      askPlugins()
      const tile = FINDV.tiles().find(t => t.dataset.id === FL.shown?.cur?.id) || qInput
      FINDV.el.querySelector('.fres').scrollTop = was.top
      tile.focus({ preventScroll: true })
    }
  } else if (n != null) FL.n = n
  if (text != null) { if (qInput.value !== text) qInput.value = text; typeFind(text) }
}
const backFind = () => {
  if (pageHash() !== lastRoute) return keepFind()
  // a book lies over this very page: the search stands there again once it is closed (drawRoute)
  if (parseRoute(location.hash).view === 'read') { FL.book = findNow(); return closeFind({ left: true }) }
  if (FL.n) { FL.n = null; drawFind(); setTimeout(() => FL.find.open && LAYERS.open(backFind), 0) } else closeFind()
}
const findNow = () => ({ hash: lastRoute, state: FL.find.save(), off: FL.off, top: FINDV.el.querySelector('.fres').scrollTop, opener: FL.opener, openerKey: FL.openerKey })
/** Closed: the page is as it was, its focus where it was. left: another page took its place. */
function closeFind ({ left = false } = {}) {
  if (!FL.find.open) return
  for (const k of ['rest', 'late', 'soon', 'look', 'next']) { clearTimeout(FL[k]); FL[k] = 0 }
  shutFindSheet()
  FL.find.end(); FL.n = null
  TYPED.said(null); FIND.typed(null); FIND.at('')
  FL.job++ // what was pressed and is not open yet stays closed, and does not start on the page that is coming
  if (!left && FL.auto && S.autoplay === FL.auto) S.autoplay = null
  PL.host?.stopRuns(); restFindHealth()
  sweepFind()
  MARKS.rows = false
  LAYERS.shut(backFind)
  document.body.classList.remove('finding'); fitRemote()
  FINDV.veil.hidden = FINDV.el.hidden = $('#qx').hidden = true
  qInput.value = ''
  const inside = document.activeElement === qInput || FINDV.el.contains(document.activeElement) || document.activeElement === document.body
  FINDV.update({ ...FL.find.view(), text: '', recent: [], deck: [], page: '' })
  if (left || !inside) { if (document.activeElement === qInput) qInput.blur(); return }
  const to = FL.opener?.isConnected ? FL.opener : FL.openerKey && byFocusKey(FL.openerKey) // drawn again meanwhile: the same one
  if (to) to.focus({ preventScroll: true }); else document.activeElement?.blur()
}
/** Another page was opened from the search: it stands there again when one comes back. */
function keepFind () {
  FL.left = findNow()
  closeFind({ left: true })
}
function leaveFind (to) {
  if (FL.find.open) keepFind()
  const was = FL.left; FL.left = null
  const back = FL.back
  if (was) FL.back = { ...was, depth: NAV.depth - 1 }
  else if (back && back.hash === to && (back.depth === NAV.depth || back.depth == null)) { FL.back = null; LAYERS.settled(() => openFind({ was: back })) }
}
// #/search?q=…: the layer over home. The address goes, so the words stay out of the history.
async function landSearch (r) {
  const { q = '', n = null } = r.query
  if (FL.find.open) closeFind({ left: true })
  putPage(href.home())
  await drawRoute()
  openFind({ text: q, n })
  askPlugins()
  qInput.focus({ preventScroll: true })
}
function placeFind () {
  const style = document.documentElement.style
  style.setProperty('--find-top', Math.max(0, Math.round($('header.top').getBoundingClientRect().bottom)) + 'px')
  style.setProperty('--find-dock', (dock.hidden ? 0 : dock.offsetHeight) + 'px')
}
addEventListener('resize', () => { if (FL.find.open) { placeFind(); if (!FIND_PHONE.matches) shutFindSheet() } })
new ResizeObserver(() => { if (FL.find.open) placeFind() }).observe($('header.top'))

function typeFind (text) {
  const was = wordsNow()
  if (FL.find.type(text, findMotes())) { FL.n = null; restFindHealth() }
  TYPED.shows(text)
  if (wordsNow() !== was) askSoon()
  drawNext()
}
/** Other words in the field: the plugins are asked once it rests. */
function askSoon () {
  clearTimeout(FL.rest); FL.rest = 0
  if (wordsNow().replace(/\s/g, '').length >= MIN_LETTERS) FL.rest = setTimeout(askPlugins, FIND_MS.rest)
}
/** The list for the words, once the key itself is on the screen: in a large library it takes longer than a key may. */
function drawNext () {
  if (FL.next) return
  const go = () => { clearTimeout(FL.next); if (FL.next) { FL.next = 0; drawFind() } }
  FL.next = setTimeout(go, 100) // a page out of sight has no frames
  requestAnimationFrame(() => setTimeout(go, 0))
}

/* what the plugins are asked, and when */
const findKey = (s, words = wordsNow()) => `${s.pid}|${s.id}|${words}`
/** Why no plugin is asked now, or null. */
function findHeld () {
  const words = stoppedWords(gateHere())
  return words && gateClosed() ? words : null
}
/** The press that opens the gate again, as its own page offers it. */
const findGate = () => gateModel(gateHere())?.rows.flatMap(r => r.acts).find(a => ['choose', 'go', 'useAgain'].includes(a.id)) || null
function findAsks (now = Date.now()) {
  const words = wordsNow() || ''
  if (words.trim().length < 2 || findHeld() || libraryOnly(parseQuery(words))) return []
  return PL.contrib.search.filter(s => !FL.off.has('p:' + s.pid)).map(s => { const rec = PL.results.get(findKey(s, words)); return { s, name: s.name, rec, state: sourceState(rec, now) } })
}
// again: those that did not answer are asked once more
function askPlugins (again = false) {
  clearTimeout(FL.rest); FL.rest = 0
  if (!FL.find.open) return
  const words = wordsNow(); const now = Date.now()
  if (FL.sent !== words) FL.find.sent()
  FL.sent = words
  for (const { s, rec, state } of findAsks(now)) {
    if (rec && !(rec.untyped && !rec.loading && TYPED.is(FL.find.text)) && !(again === true && ['failed', 'late', 'off'].includes(state)) && !askAfresh(rec.err ? { ...rec, err: null } : rec, now)) { goOn(s, words, rec); continue }
    const k = findKey(s, words)
    dropResult(k)
    const made = { pages: [], more: false, page: 0, err: null, loading: true, at: now, got: false, seq: 0 }
    PL.results.set(k, made)
    if (PL.results.size > 60) dropResult(PL.results.keys().next().value)
    loadProviderPage(s, words, made, 1)
  }
  drawFind()
}

/* the list */
const findHealth = (h, size, dur) => healthScore(h, needFor({ kind: 'video', size: size || undefined, dur: dur || undefined }) || undefined)
function findCtx () {
  const m = merged()
  const motes = new Map(R.list.map(r => [r.id, { id: r.id, name: r.name || 'a Mote', on: R.status.get(r.id) === 'online', lends: HL.fromMotes && R.listings.get(r.id)?.relay === true }]))
  return {
    self: { kind: 'here', id: 'here', name: 'this Mote', via: null },
    has: h => lib.has(h),
    disk: (h, i) => i == null ? !!cacheTorrent(h)?.files?.length && cacheTorrent(h).files.every((_, n) => !!refMark(h, n)) : !!refMark(h, i),
    motes: h => (m.origin?.get(h)?.from || []).filter(id => !FL.off.has('m:' + id)).map(id => motes.get(id)).filter(Boolean),
    isPrivate: h => entryAt(h)?.facts?.state === 'private' || HL.cache.get(h)?.facts.state === 'private',
    health: findHealth,
    facts: bookFacts,
    plays: (h, i) => {
      const f = entryAt(h)?.files?.[i]
      return !f ? null : f.m?.kind === 'audio' ? (convertFirst(f.p, type => audio.canPlayType(type)) ? 'convert' : null) : f.m?.kind === 'video' && hintsUndecodableAudio(f.p) ? 'convert' : null
    }
  }
}
// a search by health on a fresh load: most items have no score yet (only tiles seen on screen are asked about)
const findUnscored = words => usesHealth(parseQuery(words)) && healthHere() && unscoredWords(lib.all().filter(e => isHash(e.h) && healthScore(e.h) == null && HL.cache.get(e.h)?.facts.state !== 'private' && !onDiskByChoice(e.h)).length)
const FOUND_MAX = 300 // of one group of the library: a broad word is narrowed, not listed
/** Everything there is for what is typed: the library's and the linked ones' at once, the plugins' as they answered. */
function findWorks () {
  const { words, at } = readTyped(FL.find.text, findMotes())
  const typed = at.length ? { ask: askOf(parseQuery(FL.find.text)), at } : null
  const ctx = findCtx(); FL.over = 0
  const q = parseQuery(words)
  if (emptyQuery(q)) return []
  const ask = askOf(q)
  const m = merged(); const c = cat()
  const { hits } = lib.search(words, { disk: refMark, health: hh => healthScore(hh), ...booksNow() })
  const g = m.origin
    ? groupHits(c, mergeHits(hits, remoteHits(q)), hh => m.byHash.get(hh), q.sort, itemHealth, itemSeeders)
    : groupHits(c, hits, hh => lib.get(hh), q.sort, itemHealth, itemSeeders)
  const found = []; const have = new Set()
  const over = rows => { FL.over += Math.max(0, rows.length - FOUND_MAX) }
  const take = (kind, rows, total) => { over(rows); for (const x of rows) have.add(x.item); rows.slice(0, FOUND_MAX).forEach((x, n) => found.push({ kind, item: x.item, why: x.why, rows: total ? rowsFor(x, total(x.item)) : [], floor: true, n })) }
  take('movie', g.movies); take('show', g.shows, it => it.counts.episodes)
  take('album', g.music, it => it.tracks.length); take('book', g.books, it => Math.max(0, ...it.versions.map(v => v.chapters.length)))
  // names with a mistake in them, which the library's own index does not know
  if (!q.filters.length && !q.terms.some(t => t.field || t.neg) && ask.words.length) {
    const fits = name => nameFit(ask, name) >= RANK_W.tiers[2]
    for (const [kind, list] of [['movie', c.movies], ['show', c.shows], ['album', c.albums], ['book', c.books]]) {
      for (const item of list) if (!have.has(item) && fits({ title: item.title, by: item.artist || item.author, year: item.year })) found.push({ kind, item })
    }
  }
  over(g.files); g.files.slice(0, FOUND_MAX).forEach((x, n) => {
    const e = x.entry; const f = x.i == null ? null : e.files?.[x.i]
    found.push({ kind: 'file', item: { id: e.h + ':' + (x.i ?? ''), h: e.h, i: x.i, title: f ? f.p.split('/').pop() : e.n || e.h.slice(0, 12), size: f ? f.l : e.size, media: ['video', 'audio'].includes(f?.m?.kind), th: f ? f.th : e.th }, why: x.why, floor: true, n })
  })
  const works = found.map(x => libraryWork(x, ctx, ask)).filter(w => w.copies.length && w.copies.some(x => x.inLib || x.from.length))
  // until the plugins answer for a filter typed just now, what they said without it stands
  const recs = findAsks().map(a => a.rec?.seq ? a : { ...a, rec: PL.results.get(findKey(a.s, words)) }).filter(a => a.rec?.seq).sort((a, b) => a.rec.seq - b.rec.seq)
  for (const { s, rec } of recs) rec.pages.forEach((x, n) => works.push(stand(rowWork(x, { id: s.pid, sid: s.id, name: s.name, via: null }, n), ctx)))
  return ranked(gather(works, FL.added), ask, HL.me || {}, typed)
}
// Only the library's own torrents, and the rows of a plugin that holds `health`, are asked about by themselves; the rest
// after "check the sources" (rule 10). Never what only a linked Mote lists, and never one that may be private.
function askFindHealth (list, pressed = false) {
  if (!healthHere()) return
  for (const w of list.slice(0, 50)) {
    for (const c of w.copies) {
      const may = c.inLib || (c.row && badgesRow(c.row.x, false, pressed || holdsHealth(PL.host?.get(c.row.pid)?.rec.granted)))
      if (!c.hash || !may || c.here || c.private || FL.asked.has(c.hash)) continue
      FL.asked.add(c.hash)
      if (HL.seen.enter(c.hash) && wantsAsk(HL.cache.get(c.hash))) healthQueue.want(c.hash)
    }
  }
}
// What only this moment knows of the books a search asks for: how far one is read, and in which forms it is here.
function booksNow () {
  const book = (hh, i) => { const hit = cat().byRef.get(key(hh, i)); return hit?.kind === 'book' ? hit.item : null }
  return {
    read: (hh, i) => { const r = readingOf(readAt(hh, i)); return r.finished ? 'watched' : r.started ? 'progress' : 'unwatched' },
    forms: (hh, i) => { const b = book(hh, i); return b && ['read', 'listen'].filter(f => b.forms[f]) }
  }
}
function restFindHealth () { for (const hh of FL.asked) if (HL.seen.leave(hh)) healthQueue.drop(hh); FL.asked.clear() }
// Details of at most 8 cards without a picture, once the search is over and rests: for this visit only, never stored
function lookFind (v) {
  clearTimeout(FL.look)
  if (!mediaOn() || findAsks().some(a => a.state === 'asking' || a.state === 'slow') || FL.rest) return
  FL.look = setTimeout(() => {
    FL.info ||= createMediaInfo({ ...mediaReaders(), store: null, onChange: () => findSoon() })
    for (const w of wantsDetails(v, w => !!findPic(w) || FL.looked.has(w.id))) {
      const kind = { film: 'movie', show: 'show', music: 'album' }[w.kind]
      if (!kind) continue
      FL.looked.set(w.id, { kind, item: { id: w.id, title: w.title, artist: w.by || undefined, year: w.year || undefined } })
      FL.info.want(kind, [FL.looked.get(w.id).item])
    }
    if (FL.looked.size > 400) FL.looked.clear()
  }, FIND_MS.details)
}
const findInfo = w => { const x = FL.looked.get(w.id); return x && mediaOn() ? FL.info?.get(x.kind, x.item) : null }

/* drawing */
const findSoon = () => { if (FL.find.open && !FL.soon) FL.soon = setTimeout(() => { FL.soon = 0; drawFind() }, 60) }
const findThumb = w => w.item?.item.th || null
const findPic = w => findThumb(w) || w.pic?.src || lookedPicture(findInfo(w)) || null
const fileGlyph = () => svgNode('svg', { class: 'ffile', viewBox: '0 0 48 72', 'aria-hidden': 'true' }, [svgNode('path', { d: 'M12 18h16l9 9v27H12z' })])
function findArt (w, size) {
  const sq = w.kind === 'music' || w.kind === 'book'
  const cls = 'art' + (sq ? ' sq' : '')
  const th = findThumb(w)
  if (!th && w.pic) {
    const img = w.pic.src.startsWith('data:') ? h('img', { src: w.pic.src, alt: '', decoding: 'async' }) : h('img', { alt: '', crossorigin: 'anonymous', referrerpolicy: 'no-referrer', decoding: 'async', data: { psrc: w.pic.src, pid: w.pic.pid } })
    return h('span', { class: cls, 'aria-hidden': 'true' }, img)
  }
  if (w.raw && !th) return h('span', { class: cls + ' nopic', 'aria-hidden': 'true' }, fileGlyph())
  const { art, made } = coverArt({ th: th || lookedPicture(findInfo(w)), own: w.item?.item.ownTh, up: !!w.item?.item.up, seed: w.item?.item.id || w.title, title: w.title, year: size === 'tile' ? undefined : w.year, shape: sq ? 'sq' : 'poster', cls })
  return h('span', { class: cls, 'aria-hidden': 'true', ...art }, made && made.kids)
}
function drawFind () {
  if (!FL.find.open) return
  clearTimeout(FL.soon); clearTimeout(FL.next); FL.soon = FL.next = 0
  const motes = findMotes(); const words = wordsNow()
  const at = FINDV.el.contains(document.activeElement) ? document.activeElement.dataset.k : null
  const asks = findAsks()
  const any = FL.find.text.trim()
  if (any) FL.find.results(findWorks())
  const v = FL.find.view(motes)
  const held = PL.contrib.search.length ? findHeld() : null
  const off = !navigator.onLine
  const list = asks.map(a => ({ name: a.name, state: off && a.state === 'failed' ? 'off' : a.state, err: a.rec?.err, soon: a.rec?.again > 0 }))
  const waits = FL.rest > 0 || stillAsking(list)
  const net = words.trim() && !FL.n ? netFindSection(words) : null
  const empty = !v.list.length && !v.waiting && any && !(net && !net.hidden)
  FL.shown = { ...v, all: FL.find.all, text: FL.find.text, checked: FL.find.checked, canCheck: healthHere(), page: pivotOf(pageRoute()) || 'the page',
    status: off ? null : statusLine(list),
    says: sayings({
      offline: off, plugins: PL.contrib.search.length, gate: held && { text: held, label: findGate()?.label || 'torrent traffic' },
      vpn: R.list.filter(r => R.vpn.has(r.id)).map(r => r.name || 'A Mote'),
      notes: [findUnscored(words), ...asks.map(a => a.rec?.notice && NETS.notice(a.s.pid, a.rec.notice))].filter(Boolean),
      asks: asks.filter(a => a.rec?.untyped && !a.rec.loading && NETS.searches(a.s.pid)).map(a => { const to = NETS.searches(a.s.pid); return { id: findKey(a.s), text: USE_TEXT.untyped(to), label: USE_TEXT.agree(to) } })
    }),
    troubles: [FL.over > 0 && `${FL.over} more in the library: narrow the search to see them`, ...troubles(list)].filter(Boolean),
    empty: empty ? emptyWords(v, { asking: waits, motes: R.list.length, plugins: asks.length, near: v.hidden || waits ? null : nearest(FL.find.words(motes), [...cat().movies, ...cat().shows, ...cat().albums, ...cat().books].map(x => x.title)) }) : null,
    recent: FL.find.recent(), deck: any ? [] : findDeck(), net,
    more: asks.filter(a => a.rec?.more && !a.rec.loading).map(a => ({ id: findKey(a.s), label: `more from ${a.name}` })),
    lone: FL.n && words.trim() ? netFindSection(words, FL.n) : null }
  FINDV.update(FL.shown)
  if (FL.sheet) fillFindSheet()
  const t = asks.map(a => a.rec)
  clearTimeout(FL.late); const ms = nextChange(t, Date.now()); if (ms != null) FL.late = setTimeout(drawFind, ms + 20)
  askFindHealth(v.list, FL.find.checked)
  lookFind(v)
  fillFindPictures(FINDV.el, asks)
  if (at && !FINDV.el.contains(document.activeElement)) FINDV.el.querySelector(`[data-k="${CSS.escape(at)}"]`)?.focus({ preventScroll: true })
  if (document.body.classList.contains('pad')) padDrawn()
}
// each answer keeps its own pictures (pictureStore), and lets them go with it
function fillFindPictures (root, asks) {
  const imgs = [...root.querySelectorAll('img[data-psrc]')]
  if (!imgs.length) return
  for (const { s, rec } of asks) {
    const mine = imgs.filter(i => i.dataset.pid === s.pid && i.dataset.psrc)
    if (rec && mine.length) fillPluginImages({ querySelectorAll: () => mine }, s.pid, rec.blobs || (rec.blobs = pictureStore(u => URL.revokeObjectURL(u))))
  }
}
// "go on with": the three the home page would start with
const findDeck = () => onDeck(localCat()).slice(0, 3).map(x => h('button', { class: 'ftile', type: 'button', data: { k: 'fdeck:' + key(x.ref.h, x.ref.i) }, onclick: () => { if (x.form === 'read') return goFind(href.read(x.ref.h, x.ref.i)); if (x.kind === 'book') { playBook(x.item); closeFind() } else playRef(x.ref) } },
  (() => { const sq = x.kind === 'book'; const t = x.show ? x.show.title : x.item.title; const { art, made } = coverArt({ th: x.show ? x.show.th : x.item.th, own: x.show?.ownTh || x.item.ownTh, up: !!x.item.up, seed: x.show?.id || x.item.id, title: t, shape: sq ? 'sq' : 'poster', cls: 'art' + (sq ? ' sq' : '') }); return h('span', { class: 'art' + (sq ? ' sq' : ''), 'aria-hidden': 'true', ...art }, made && made.kids) })(),
  h('span', { class: 'ft', dir: 'auto' }, x.show ? x.show.title : x.item.title)))

/* what a card does */
async function playFind (w, c) {
  FL.find.remember()
  const l = c.lib
  if (l) {
    if (c.reads) return goFind(href.read(l.text.ref.h, l.text.ref.i))
    if (c.opens) return goFind(l.kind === 'file' ? href.torrent(l.item.h, l.item.i ?? undefined) : findPage({ item: l }))
    if (l.kind === 'movie') return playRef(l.v.parts[0])
    if (l.kind === 'show') {
      const mine = l.ep ? [l.ep] : l.item.episodes.filter(ep => ep.versions.some(v => v.parts[0]?.h === l.hash))
      const ep = mine.find(x => x.pos || x.progress) && onDeck({ movies: [], shows: [{ ...l.item, episodes: mine }], books: [] }, 0)[0]?.item || mine.find(x => !x.watched) || mine[0]
      return playRef((l.v || ep.versions.find(v => v.parts[0]?.h === l.hash) || ep.versions[0]).parts[0])
    }
    if (l.kind === 'album') return playSongs('album:' + l.item.id, false, l.v.tracks.map(t => t.ref))
    if (l.kind === 'book') { closeFind(); return l.v === l.item.versions[0] ? playBook(l.item) : playBookAt(l.v.chapters, 0, 0) }
    return playRef({ h: l.item.h, i: l.item.i })
  }
  if (padPresses && barred(c)) return toast('Open it on this device.', 'bad')
  if (c.row.x.net) return openNet(c.row.pid, c.row.x.net)
  if (linkOnly(c)) { if (c.row.x.link) window.open(c.row.x.link, '_blank', 'noopener,noreferrer'); return }
  return openRow(c, !c.opens)
}
/** A plugin's row: its torrent's page, or play. Closing the search before it is there calls it off. */
async function openRow (c, play) {
  const { x, pid, sid } = c.row; const job = ++FL.job
  const still = () => job === FL.job
  try {
    if (!x.hash) doing(c, 'fetching…')
    const { magnet, fields } = x.hash ? { magnet: x.magnet, fields: x.fields } : await sourceResult(pid, x, sid)
    if (!still()) return
    const hash = x.hash || parseMagnet(magnet)?.hash
    if (hash) FL.added.add(hash)
    const auto = FL.auto = play && hash ? { hash, idx: null, find: true } : null // as a share link that says play
    if (auto) S.autoplay = auto
    if (await openFromPlugin(magnet, pid, fields, still) !== true && S.autoplay === auto) S.autoplay = null
  } catch (err) { if (still()) toast(`${pluginName(pid)}: ${err.message}`, 'bad') } finally { if (FL.doing.get(c.id) === 'fetching…') doing(c, null) }
}
const goFind = to => { location.hash = to }
function doing (c, word) { if (word) FL.doing.set(c.id, word); else FL.doing.delete(c.id); findSoon() }
/** The item's own page here, or null. */
function findPage (w) {
  const it = w.item?.item
  return { movie: () => href.movie(it.id), show: () => href.show(it.id), album: () => href.album(it.artistId, it.id), book: () => href.book(it.id), file: () => href.torrent(it.h, it.i ?? undefined) }[w.item?.kind]?.() || null
}
async function addFind (c) {
  if (c.lib) { addRemote(c.refs); return findSoon() }
  const { x, pid, sid } = c.row
  try {
    if (!x.hash) doing(c, 'fetching…')
    const { magnet, fields } = x.hash ? { magnet: x.magnet, fields: x.fields } : await sourceResult(pid, x, sid)
    const r = pluginDeps().lib.add(magnet, fields?.title || x.title, pid, fields)
    toast(r?.added ? 'Added to the library' : 'Already in the library'); meetsAdd()
    const hash = x.hash || parseMagnet(magnet)?.hash
    if (hash) FL.added.add(hash)
    doing(c, x.hash || !hash ? null : { hash })
  } catch (err) { doing(c, null); toast(`${pluginName(pid)}: ${err.message}`, 'bad') }
}
/** What one copy can do besides play: its page here, into the library, its page at its site. */
function findActs (_, c) {
  const out = []; const x = c.row?.x; const add = addWord(c, FL.doing.get(c.id), h => lib.has(h))
  const page = c.lib && findPage({ item: c.lib })
  if (page) out.push({ k: 'details:' + c.id, label: 'details', to: page, run: () => FL.find.remember() })
  else if (x?.hash || x?.resolvable) out.push({ k: 'details:' + c.id, label: 'details', run: () => { FL.find.remember(); openRow(c, false) } })
  if (add && add !== 'add') out.push({ k: 'add:' + c.id, label: add, off: true })
  else if (add) out.push({ k: 'add:' + c.id, label: 'add', pad: c.lib ? 'no' : undefined, run: () => addFind(c) })
  if (c.link) out.push({ k: 'page:' + c.id, label: 'its page', href: c.link })
  return out
}
// the bridge's count once it is known, until then the site's own
function findSeeds (c) {
  const n = (c.hash && !c.private ? HL.cache.get(c.hash)?.facts.s : null) ?? c.seeds
  return n == null ? null : plural(n, 'seeder')
}
function findTail (w) {
  const c = w.copies[0]; const out = []
  const own = c.private || c.row?.x.ownTrackers
  const refs = c.refs || (c.hash && !own ? c.hash : null)
  if (refs && !own) {
    const motes = motesFor(refs)
    const a = motes.length ? thereLink(motes, partsNow(refs)) : null
    if (a?.mote) out.push({ k: 'there', label: a.label, pad: 'no', run: () => pressThere(a, refs, w.title) })
    else if (a) for (const l of thereLines(motes, partsNow(refs)).filter(l => l.mote && !l.disabled).slice(0, 2)) out.push({ k: l.id, label: l.label, pad: 'no', run: () => pressThere(l, refs, w.title) })
  }
  return out
}
// the episodes, songs or chapters the words picked out, each plays
function findRows (w) {
  const ctx = w.item?.kind
  return w.rows.map((x, n) => ({ k: 'row:' + n, label: ctx === 'show' ? [x.episode != null && episodeCode(x), x.title].filter(Boolean).join(' ') : x.title || 'untitled', run: () => {
    FL.find.remember()
    if (ctx === 'album') playRef(x.ref, { order: orderFrom('album:' + w.item.item.id, x.ref) })
    else if (ctx === 'book') { const v = w.item.item.versions.find(v => v.chapters.includes(x)); closeFind(); playBookAt(v.chapters, v.chapters.indexOf(x), 0) } else playRef(x.versions[0].parts[0])
  } }))
}

/* a phone's sheet, and the sheet of the sources */
function fillFindSheet () {
  const w = FL.shown.cur
  if (!w) return shutFindSheet()
  const at = FL.sheet.contains(document.activeElement) ? document.activeElement.dataset.k : null
  FL.sheet.replaceChildren(...FINDV.paneKids(w, FL.shown))
  fillFindPictures(FL.sheet, findAsks())
  if (at) FL.sheet.querySelector(`[data-k="${CSS.escape(at)}"]`)?.focus({ preventScroll: true })
}
function openFindSheet () {
  if (!FL.shown?.cur) return
  const root = h('div', { class: 'fsheet' })
  FL.sheet = root
  fillFindSheet()
  const shut = FL.sheetShut = modal(root)
  LAYERS.open(shutFindSheet)
  root.closest('.dlg').addEventListener('closed', () => { if (FL.sheetShut === shut) { FL.sheet = FL.sheetShut = null; LAYERS.shut(shutFindSheet) } })
}
function shutFindSheet () { FL.sheetShut?.() }
function openFindSources () {
  const row = (id, name, what, fixed) => h('label', { class: 'fsw' }, h('input', { type: 'checkbox', checked: !FL.off.has(id) || null, disabled: fixed || null, onchange: ev => { if (ev.target.checked) FL.off.delete(id); else FL.off.add(id); FL.find.anew(); askPlugins() } }), h('span', {}, name, h('span', { class: 'what' }, what)))
  const close = modal(h('h3', {}, LAYER_TEXT.where), row('here', 'this Mote', 'your library', true),
    R.list.map(r => row('m:' + r.id, r.name || 'a Mote', 'a linked Mote · its library')),
    [...new Map(PL.contrib.search.map(s => [s.pid, s])).values()].map(s => row('p:' + s.pid, s.name, 'a plugin here')),
    h('div', { class: 'foot' }, h('span', {}), h('button', { class: 'btn sm', type: 'button', onclick: () => close() }, 'done')))
}

// a press that may take words out of the field
function findText (press) {
  const was = wordsNow()
  const text = press()
  if (!padPresses && TYPED.is(FL.shown?.text)) TYPED.said(text)
  qInput.value = text
  if (wordsNow() !== was) askSoon()
  drawFind()
}
const FINDV = findView(h, {
  close: () => closeFind(),
  art: findArt,
  artKey: w => findPic(w) ? String(findPic(w)).slice(0, 300) : w.title + (w.year || ''),
  icon,
  // a tile under a remote, or Enter on it, plays; a finger or a mouse chooses it
  press: (id, ev) => {
    FL.find.pick(id)
    const w = FL.find.view(findMotes()).cur
    if (padPresses) return w && playFind(w, w.copies[0])
    drawFind()
    if (FIND_PHONE.matches && ev.detail >= 0) openFindSheet()
  },
  pick: id => {
    if (FL.shown?.cur?.id === id) return
    FL.find.pick(id)
    FL.shown = { ...FL.shown, ...FL.find.view(findMotes()) }
    FINDV.ring(id); FINDV.paneNow(FL.shown.cur, FL.shown); fillFindPictures(FINDV.el, findAsks())
  },
  play: (w, c) => playFind(w, c),
  chip: key => findText(() => FL.find.press(key, findMotes())),
  widen: kind => { FL.find.widen(kind); drawFind() },
  more: () => { FL.find.more(); drawFind() },
  sortIn: () => { FL.find.sortIn(); drawFind() },
  status: () => askPlugins(true),
  where: () => openFindSources(),
  check: () => { FL.find.check(); drawFind() },
  mean: text => meanFind(text),
  say: (act, id, ev) => {
    if (act === 'again') askPlugins(true)
    else if (act === 'motes') loadRemotes().then(findSoon)
    else if (act === 'gate') { const a = findGate(); if (a) gateAct(a.id, ev); else goFind(href.mote()) } else if (act === 'plugins') goFind(href.plugins())
    else {
      const a = findAsks().find(a => findKey(a.s) === id)
      if (a && act === 'more') loadProviderPage(a.s, wordsNow(), a.rec, (a.rec.page || 1) + 1)
      if (a && act === 'ask') { a.rec.err = null; loadProviderPage(a.s, wordsNow(), a.rec, 1, 0, true) }
    }
  },
  empty: (id, value) => {
    if (id === 'clear') findText(() => FL.find.clearFilters(findMotes())); else if (id === 'near') meanFind(value)
    else if (id === 'plugins') goFind(href.plugins()); else { closeFind(); $('#btn-open').click() }
  },
  tail: findTail,
  page: findPage,
  acts: findActs,
  seeds: findSeeds,
  barred,
  rows: findRows,
  // what matched, where the card does not say it already
  why: w => whyText(w.why.filter(x => !['title', 'artist', 'author', 'name'].includes(x.field)))
})
$('header.top').after(FINDV.veil, FINDV.el)
FINDV.el.addEventListener('scroll', () => { if (FL.find.open && FINDV.el.querySelector('.fres').scrollTop > 0) FL.find.touch() }, { capture: true, passive: true })
// a link to a page of the search (a network's find) opens in the layer; any other leads away
FINDV.el.addEventListener('click', ev => {
  const a = ev.target.closest('a[href^="#"]')
  if (!a || ev.ctrlKey || ev.metaKey || ev.shiftKey) return
  const r = parseRoute(a.getAttribute('href'))
  if (r.view !== 'search') return
  ev.preventDefault(); FL.n = r.query.n || null; drawFind()
})
/** A remote in the layer: the cards and the chosen one's pane are two sides. Up and down stay on theirs, left and right change it. */
const findSide = (el, a = document.activeElement) => a.closest('.fpane') ? !el.closest('.fres') : !a.closest('.fres') || !el.closest('.fpane')
const findAcross = dir => document.activeElement.closest('.fpane') ? dir === 'left' && FINDV.el.querySelector('.ftile.cur') : dir === 'right' && document.activeElement.closest('.fres') && FINDV.el.querySelector('.fpane .fgo .btn')
/** An arrow in the layer. -> did it do something? */
function stepFind (k) {
  if (FL.next) drawFind()
  const tiles = FINDV.tiles(); const a = document.activeElement
  const i = tiles.indexOf(a)
  if (i < 0 && a !== qInput) return false
  const to = stepTo(k, tiles.map(t => { const r = t.getBoundingClientRect(); return { x: r.left, y: r.top } }), i)
  if (to == null) return false
  const el = to < 0 ? qInput : tiles[to]
  el.focus({ preventScroll: true })
  if (to >= 0) el.scrollIntoView({ block: 'nearest' })
  return true
}
document.addEventListener('keydown', ev => {
  if (!FL.find.open || !$('#modal').hidden || !theater.hidden || ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey) return
  const a = document.activeElement
  if (a !== qInput && !FINDV.el.contains(a) && a !== document.body && a?.id !== 'qx') return
  const chips = FINDV.chips(); const c = chips.indexOf(a)
  // from the field straight to the filters, past the header's own controls, and back
  if (ev.key === 'Tab' && a === qInput && !ev.shiftKey && (chips[0] || FINDV.tiles()[0])) { ev.preventDefault(); (chips[0] || FINDV.tiles()[0]).focus() } else if (ev.key === 'Tab' && ev.shiftKey && a === (chips[0] || FINDV.tiles()[0])) { ev.preventDefault(); qInput.focus() } else if (c >= 0 && (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft')) { ev.preventDefault(); chips[(c + (ev.key === 'ArrowRight' ? 1 : chips.length - 1)) % chips.length].focus() } else if (c >= 0 && ev.key === 'ArrowDown') { ev.preventDefault(); FINDV.tiles()[0]?.focus() } else if (ev.key.startsWith('Arrow') && !ev.shiftKey) { if (stepFind(ev.key)) ev.preventDefault() } else if (ev.key === 'Enter' && a.classList.contains('ftile') && a.dataset.id) {
    ev.preventDefault()
    const w = FL.shown?.list.find(x => x.id === a.dataset.id)
    if (w && !ev.repeat) playFind(w, w.copies[0])
  }
})
addEventListener('online', findSoon); addEventListener('offline', findSoon)

// sort:health: a catalog item by its first torrent, a search's file row by its own
const itemHealth = x => x.h ? healthScore(x.h) : x.kind === 'movie' ? healthScore(markHash(x), versionNeed(x.versions?.[0])) : healthScore(hashOf(x))
const itemSeeders = x => HL.cache.get(x.h || (x.kind === 'movie' ? markHash(x) : hashOf(x)))?.facts.s ?? null

/* ---- files (torrent inventory) ---- */

// torrents | on disk | backup: on disk only with a bridge that caches; backup leads to its tab in settings
function filesNav (on) {
  renderSubnav([
    { label: 'torrents', href: href.list('files'), on: on === 'files' },
    controls() === 'controls' && { label: 'on disk', href: href.disk(), on: on === 'disk' },
    { label: 'backup', href: href.backup() }
  ].filter(Boolean))
}

function filesView (items) {
  filesNav('files')
  return [h('section', { class: 'shelf' },
    heading('files', 0, items.length > 0 && h('span', { class: 'n' }, plural(items.length, 'torrent'))),
    items.length
      ? h('div', { class: 'grid' }, items.map(tile))
      : h('p', { class: 'empty' }, 'No torrents. Open a magnet link or .torrent file, or ', h('a', { class: 'link', href: href.backup() }, 'import a library'), '.')),
  items.length > 0 && libraryFooter()]
}

function tile (e) {
  const k = e.cls?.kind || 'other'
  const name = e.n || 'Waiting for metadata ' + e.h.slice(0, 8)
  const mark = cacheTorrent(e.h) ? torrentSummary(cacheTorrent(e.h)).mark : null
  const word = controls() === 'controls' ? null : mark // else its corner says it
  return withCorner(h('div', { class: 'tile' },
    h('a', { href: href.torrent(e.h) },
      h('div', { class: 'art', ...artProps(e.th, e.h) },
        !e.th && h('span', { class: 'tt', 'aria-hidden': 'true' }, name),
        (e.files || word) && h('span', { class: 'badge' }, e.files && KIND_LABEL[k], e.files && word && ' · ', word && h('span', { class: 'disk ' + word }, MARK_LABEL[word]))),
      // Without art the title is already drawn inside the tile; keep this one for screen readers only.
      h('div', { class: e.th ? 't' : 't vh' }, name),
      tileLine(e.files ? [e.cls?.detail, fmtBytes(e.size)].filter(Boolean).join(' · ') : 'No file list yet', healthMark(e.h, { onDisk: mark === 'kept' || mark === 'cached' }), srcOf([e.h], true))),
    ib('close', 'Remove ' + name, () => removeTorrent(e.h, () => { rerender(); view.focus(); toast('Removed') }), { cls: 'x', tip: 'Remove' })), { k: href.torrent(e.h), name, ...torrentCorner(e) })
}

/* ---- on disk: everything the bridge has cached and kept ---- */

function diskView () {
  filesNav('disk')
  if (engine.mode !== 'bridge') {
    return [heading('on disk', 0), noBridge(CONTROLS_TEXT.bridge)]
  }
  if (!C.state) {
    if (C.failed) return [heading('on disk', 0), h('p', { class: 'quietline' }, 'The bridge did not answer. ', h('button', { class: 'link', type: 'button', onclick: () => { C.failed = false; refreshSection(true) } }, 'try again'))]
    refreshCache().then(st => { if (!st) C.failed = true; refreshSection(true) })
    return [heading('on disk', 0), empty('Asking the bridge…')]
  }
  const o = overview(C.state, hh => lib.has(hh))
  const u = o.usage
  const shares = diskShareLine(C.state, R.share)
  // GET /state says only whether sharing runs; a wish that waits (0.10) is in GET /share. Asked of a 0.9 bridge once.
  if (C.state.share?.available && (!R.share || R.share.unread || keepsWish(R.share)) && Date.now() - R.shareAt > 10e3) {
    const was = shareSig()
    loadShare().then(() => { if (shareSig() !== was && pageRoute().view !== 'bridges') refreshSection(true) })
  }
  const meter = u.fraction != null && h('div', { class: 'meter', role: 'img', 'aria-label': u.text }, h('i', { style: { width: (u.fraction * 100).toFixed(1) + '%' } }))
  const head = h('section', { class: 'diskhead' },
    h('p', {}, h('strong', {}, u.text), o.totals.kept > 0 && ` · ${fmtBytes(o.totals.kept)} kept`),
    meter,
    C.state.cache?.dir && h('p', { class: 'small' }, 'cache: ', pathText(C.state.cache.dir, 'Copy the cache folder')),
    o.keepDir && h('p', { class: 'small' }, 'kept files: ', pathText(o.keepDir, 'Copy the keep folder')),
    !u.on && h('p', { class: 'quietline' }, CONTROLS_TEXT.off),
    shares && h('p', { class: 'small' }, shares.text, h('a', { class: 'link', href: href.devices('sharing') }, shares.link)))
  const out = [heading('on disk', o.rows.length), head]
  out.push(o.rows.length ? h('div', { class: 'list' }, o.rows.map(diskRow)) : empty('Nothing cached or kept yet. Files you play, warm or keep appear here.'))
  if (o.known.length) {
    out.push(h('section', { class: 'dsec gap-top' },
      h('div', { class: 'sec-h' }, h('h2', {}, 'known to the bridge, not in the library'),
        h('button', { class: 'link more', type: 'button', data: { k: 'adopt-all' }, onclick: () => { for (const r of o.known) adopt(r.t); toast(`Added ${plural(o.known.length, 'torrent')}`) } }, 'add all')),
      h('div', { class: 'list' }, o.known.map(diskRow))))
  }
  return out
}

function adopt (t) {
  // `original` (0.7.3) holds every tracker the bridge stored; `magnet` only the shareable ones
  const m = parseMagnet(t.original || t.magnet || '')
  lib.upsert(t.infoHash, adoptEntry(t, libraryTrackers(lib.get(t.infoHash)?.tr, m?.trackers)))
}

function diskRow (r) {
  const sum = r.sum
  const k = r.hash.slice(0, 12)
  const keptFiles = (r.t.files || []).map((f, i) => ({ f, i, fs: sum.files[i] })).filter(x => x.fs.state === 'kept')
  const title = r.inLibrary
    ? h('a', { class: 'rt', href: href.torrent(r.hash), data: { k: 'd:' + k } }, lib.get(r.hash)?.n || r.name)
    : h('div', { class: 'rt' }, r.name)
  return h('div', { class: 'row disk', data: { disk: sum.mark || '' } },
    h('div', { class: 'ficon' }, icon('folder')),
    h('div', { class: 'rmain' }, title,
      h('div', { class: 'rs' }, h('span', {}, sum.text), h('span', {}, 'of ' + fmtBytes(sum.total)), !r.inLibrary && h('span', {}, 'not in the library')),
      keptFiles.length > 0 && h('ul', { class: 'kept' }, keptFiles.map(x => h('li', {},
        h('span', { class: 'cs kept' }, 'kept'), ' ', x.f.path.split('/').pop(), ' · ', fmtBytes(x.fs.length), ' · ',
        x.fs.localPath ? pathText(x.fs.localPath) : keptPlace(x.fs), ' ',
        h('button', { class: 'link danger', type: 'button', data: { k: 'dk:' + k + ':' + x.i }, 'aria-label': 'Delete kept file ' + x.f.path, onclick: () => deleteKept(r.hash, x.i) }, 'delete file'))))),
    h('div', { class: 'ract' },
      srcCell([r.hash]),
      r.inLibrary
        ? ib('link', 'Share ' + r.name, () => openShare(r.hash, null), { tip: 'Share link', data: { k: 'ds:' + k } })
        : !r.net && h('button', { class: 'btn sec sm', type: 'button', data: { k: 'da:' + k }, onclick: () => { adopt(r.t); toast('Added to the library') } }, 'add to library'),
      NETWORKS_OFFERED && r.net && !r.inLibrary && ib('link', 'Share ' + r.name, () => openShare(r.hash, null), { tip: 'Share link', data: { k: 'ds:' + k } }),
      r.t.magnet && !r.net && ib('share', 'Copy magnet link of ' + r.name, () => copyText(r.t.magnet, 'Magnet link copied'), { tip: 'Copy magnet', data: { k: 'dm:' + k } }),
      sum.cached > 0 && ib('trash', 'Drop cached data of ' + r.name, () => dropCached(r.hash), { tip: 'Drop cached data', data: { k: 'dd:' + k } })))
}

function libraryFooter () {
  const u = lib.usage()
  return h('footer', { class: 'fine' },
    h('p', { class: 'syncline', id: 'syncline' }, storeLine()),
    `${plural(u.count, 'torrent')} · ${(u.bytes / 1024).toFixed(1)} KB of ~${Math.round(u.limit / 1048576)} MB local storage · `,
    h('a', { class: 'link', href: href.backup() }, 'export or import'),
    h('p', { class: 'peekline' }, peekOn() ? 'Covers and tags are read from inside new torrents (a few MB at most each) · ' : 'Covers and tags are read only from torrents you open · ',
      h('button', { class: 'link', type: 'button', onclick: () => { lib.setPref('peek', peekOn() ? 0 : null); if (peekOn()) { schedulePeekScan(); peekQueue.pump() } refreshSection(true) } }, peekOn() ? 'turn off' : 'turn on')))
}

/* ---- movies ---- */

// Sub-pivots and the sort select of a list screen; the defaults stay out of the URL.
function listNav (viewName, st, labels) {
  const link = (f, sort) => href.list(viewName, { f: f === st.tabs[0] ? null : f, sort: sort === st.sorts[0] ? null : sort })
  renderSubnav(
    st.tabs.map(t => ({ label: labels[t] || t, href: link(t, st.sort), on: t === st.tab })),
    st.sorts.length > 0 && { options: st.sorts, value: st.sort, href: v => link(st.tab, v) })
}

function moviesView (c, query) {
  const st = listState('movies', query)
  const look = mediaLook('movies')
  const nf = noDetails('movies')
  // collections, other videos, needs a look and no details only appear as tabs when there is something in them
  const tabs = st.tabs.filter(t => t === st.tab || (t === 'collections' ? c.collections.length : t === 'other' ? c.others.length : t === 'look' ? look.length : t === 'nf' ? nf.length : true))
  listNav('movies', { ...st, tabs, sorts: st.tab === 'look' || st.tab === 'nf' ? [] : st.sorts }, { other: 'other videos', look: lookTab(look), nf: missingTab(nf.length) })
  if (st.tab === 'look') return lookList(look)
  if (st.tab === 'nf') return noDetailsList('movies', nf)
  if (st.tab === 'collections') {
    const list = sortItems(c.collections, st.sort === 'year' ? 'title' : st.sort)
    return [heading('collections', list.length), list.length
      ? h('div', { class: 'grid pt' }, list.map(col => mediaTile({ link: href.collection(col.id), shape: 'poster', title: col.name, sub: plural(col.movies.length, 'movie'), th: col.th, own: col.ownTh, seed: col.id, src: col.movies.flatMap(hashesOf) })))
      : empty('No collections.')]
  }
  if (st.tab === 'other') {
    const list = sortItems(c.others, st.sort)
    return [heading('other videos', list.length), list.length ? h('div', { class: 'list' }, list.map(otherRow)) : empty('No other videos.')]
  }
  const list = sortItems(filterItems(c.movies, { unwatched: st.tab === 'unwatched' }), st.sort)
  return [heading(st.tab === 'unwatched' ? 'unwatched' : 'movies', list.length), st.tab === 'all' && lookNote('movies', look), st.tab === 'all' && missingNote('movies', nf), list.length ? h('div', { class: 'grid pt' }, list.map(movieTile)) : empty('No movies.'), mediaFooter()]
}

/* ---- needs a look: films, shows and albums the indexer was unsure of (review.js) ---- */

// the library's own items only (nothing of another bridge's can be edited here), and none while a bridge's are shown
const mediaLook = viewName => remoteFilter() ? [] : needLookMedia(localCat(), viewName, { has: hh => lib.has(hh) })

const lookTab = look => look.length ? 'needs a look · ' + look.length : 'needs a look'
const lookNote = (viewName, look) => look.length > 0 && h('p', { class: 'quietline' }, lookLine(viewName, look.length) + ' ',
  h('a', { class: 'link', href: href.list(viewName, { f: 'look' }) }, 'have a look'))
const lookList = look => [
  // data-k: focus put on the heading stays there when the list is drawn again
  h('div', { class: 'sec-h' }, h('h2', { tabindex: '-1', id: 'look-h', data: { k: 'look-h' } }, 'needs a look'), look.length > 0 && h('span', { class: 'n' }, look.length)),
  look.length ? h('div', { class: 'rows' }, look.map((x, n) => mediaLookRow(x, look[n + 1] || look[n - 1]))) : empty('Nothing needs a look.')]

// One film, show or album: why, and the ways to settle it. As for books (lookRow), focus moves on to the
// next row once this one is gone.
function mediaLookRow (item, next) {
  const k = x => x.kind + ':' + x.id
  const done = () => {
    refreshSection(true)
    const to = next && view.querySelector(`[data-k="${CSS.escape('look-edit:' + k(next))}"]`)
    ;(to || $('#look-h'))?.focus({ preventScroll: true })
  }
  const album = item.kind === 'album'
  const link = item.kind === 'movie' ? href.movie(item.id) : item.kind === 'show' ? href.show(item.id) : href.album(item.artistId, item.id)
  const sub = item.kind === 'movie' ? [item.year, fmtBytes(item.versions[0].size)] : item.kind === 'show' ? [showLine(item)] : [item.artist, plural(item.tracks.length, 'track'), fmtLength(item.dur, item.durEst)]
  const book = album && item.unsure.includes('long')
  return h('div', { class: 'row' },
    h('div', { class: 'ficon ' + (album ? 'audio' : 'video') }, icon(album ? 'audio' : 'video')),
    h('div', { class: 'rmain' },
      h('a', { class: 'rt', href: link }, item.title),
      h('div', { class: 'rs' }, ...sub.filter(Boolean).map(w => h('span', {}, w)), ...unsureWords(item).map(w => h('span', {}, w)))),
    h('div', { class: 'ract' },
      h('button', {
        class: 'btn sec sm',
        type: 'button',
        data: { k: 'look-edit:' + k(item) },
        'aria-label': (book ? 'file as an audiobook: ' : 'edit ') + item.title,
        onclick: () => album ? identifyAudio(item.refs, book ? asBook(item) : albumFields(item), null, { stay: true, then: done }) : identifyGroup(item, done)
      }, book ? 'it\u2019s a book' : 'edit'),
      asIs(item) && h('button', { class: 'btn sec sm', type: 'button', data: { k: 'look-ok:' + k(item) }, 'aria-label': item.title + ' is fine as is', onclick: () => { lib.setOverrides(item.refs, asIs(item)); toast('Kept as it is'); done() } }, 'fine as is')))
}

// A film's title and year, or a show's name, for every file of it at once (a film in parts, a season pack).
function identifyGroup (item, then) {
  const movie = item.kind === 'movie'
  const field = (label, name, value, attrs = {}) => h('label', { class: 'field' }, h('span', {}, label), h('input', { name, value: value ?? '', autocomplete: 'off', ...attrs }))
  const num = v => v === '' || v == null || isNaN(+v) ? undefined : +v
  const form = h('form', {
    onsubmit: ev => {
      ev.preventDefault()
      const d = Object.fromEntries(new FormData(ev.target))
      if (movie) lib.setOverrides(item.refs, { type: 'movie', title: d.title.trim(), year: num(d.year) })
      else lib.setShow(item.refs, d.show.trim()) // the episodes' own season and number stay
      close()
      toast('Saved')
      then?.()
    }
  },
  h('div', { class: 'fields' }, movie
    ? [field('title', 'title', item.title), field('year', 'year', item.year, { inputmode: 'numeric' })]
    : field('show', 'show', item.title === UNKNOWN_SHOW ? '' : item.title)),
  h('div', { class: 'foot' }, h('span', {}, 'For ' + plural(item.refs.length, 'file') + '.'), h('div', { class: 'ract' }, h('button', { class: 'btn sm', type: 'submit' }, 'save'))))
  const close = modal(h('h3', {}, 'identify'), form)
}

function otherRow (o) {
  return h('div', { class: 'row', data: { ref: key(o.ref.h, o.ref.i) } },
    h('div', { class: 'ficon video', ...artProps(o.th) }, !o.th && icon('video')),
    h('div', { class: 'rmain' },
      h('a', { class: 'rt', href: href.torrent(o.ref.h, o.ref.i), onclick: rememberOrigin, data: { k: 'o:' + o.id } }, o.title),
      h('div', { class: 'rs' }, h('span', {}, fmtBytes(o.size)), nameOf(o.ref.h) && h('span', {}, nameOf(o.ref.h)), !acts(o.ref.h) && h('span', {}, badgeFor(o)), diskChip(o.ref.h, o.ref.i))),
    h('div', { class: 'ract' }, acts(o.ref.h) && ib('edit', 'Identify ' + o.title, () => identify(o.ref), { tip: 'Identify', data: { k: 'id:' + o.id } })))
}

// A library chosen in the scope switch may only hide the item: say so, and show everything without leaving it.
// The item is named as its page would name it when anything holds it (labels.js missingHeading).
function notFound (kind, id, back) {
  const miss = missingModel(librarySources(), SRC.filter)
  const head = missingHeading(kind, findIn([localCat(), wholeCat()], kind, id))
  return [h('a', { class: 'back', href: back.href }, icon('back'), ' ' + back.label), h('h1', { class: 'display' }, head.title),
    head.line && h('p', { class: 'small' }, head.line), empty(miss.text),
    miss.action && h('p', {}, h('button', { class: 'btn', type: 'button', data: { k: miss.action.k, pad: 'target', padStart: '' }, onclick: () => setLibraryFilter(miss.action.filter) }, miss.action.label))]
}

// Every file behind an item, for "mark watched".
const allParts = item => item.versions.flatMap(v => v.parts)
function setWatchedAll (refs, on) { for (const r of refs) if (acts(r.h)) lib.setWatched(r.h, r.i, on) }
const section = (label, kids) => h('section', { class: 'dsec' }, label && h('h2', {}, label), h('div', { class: 'list' }, kids))

function movieView (c, id) {
  const mv = find(c, 'movie', id)
  if (!mv) return notFound('movie', id, { href: href.list('movies'), label: 'movies' })
  const v = mv.versions[0]
  const first = v.parts[0]
  const p = mv.progress
  const resume = p && p.t >= 60 && !(p.d > 0 && p.t >= p.d * 0.9)
  const col = mv.collection && find(c, 'collection', mv.collection)
  const subs = [...new Map(mv.versions.flatMap(ver => ver.subs).map(s => [subLabel(s) + s.loadable, s])).values()]
  S.next = [resume && p.ref, first].filter(r => r && acts(r.h)) // the bridge pre-rolls what play or resume reads
  return [
    h('a', { class: 'back', href: col ? href.collection(col.id) : href.list('movies') }, icon('back'), ' ', col ? h('span', { class: 'nm' }, col.name) : 'movies'),
    h('section', { class: 'detail' },
      dartOf({ th: mv.th, own: mv.ownTh, seed: mv.id, title: mv.title, year: tileYear(mv), kind: 'movie' }),
      h('div', { class: 'dmain' },
        h('h1', { class: 'display' }, mv.title),
        mv.edition && h('p', { class: 'edition' }, mv.edition),
        h('p', { class: 'small' }, movieLine(lineItem(mv))),
        srcLine(hashesOf(mv)),
        healthLine(first.h, { need: versionNeed(v), local: !!refMark(first.h, first.i) }),
        whyNotLine(first.h, v.parts.length === 1 ? first.i : null),
        mediaAbout('movie', mv),
        ...movieState(mv),
        // a source's words, unless what was looked up goes first (mediaAbout shows them then, after its own)
        ownWords(mv) && mv.about?.genres && h('p', { class: 'small' }, mv.about.genres.slice(0, 5).join(', ')),
        ownWords(mv) && mv.about?.summary && h('p', { class: 'summary' }, mv.about.summary),
        h('div', { class: 'actions' },
          // data-pad-start: where a remote starts on this page (resume when there is one)
          h('button', { class: 'btn', type: 'button', data: { k: 'play', ...(resume ? {} : { padStart: '' }) }, onclick: () => playRef(first, { fromStart: true }) }, [icon('play'), 'play']),
          resume && h('button', { class: 'btn sec', type: 'button', data: { k: 'resume', padStart: '' }, onclick: () => playRef(p.ref) }, 'resume ' + fmtTime(p.t)),
          remoteOnly(mv.refs) ? addButton(mv.refs) : [
            h('button', { class: 'btn sec', type: 'button', data: { k: 'share' }, onclick: () => openShare(first.h, first.i) }, [icon('share'), 'share']),
            h('button', { class: 'btn sec', type: 'button', data: { k: 'watched' }, onclick: () => setWatchedAll(allParts(mv), !mv.watched) }, mv.watched ? 'mark unwatched' : 'mark watched'),
            h('button', { class: 'btn sec', type: 'button', data: { k: 'identify' }, onclick: () => identify(first, v.parts) }, 'edit')],
          pluginItemActions(mv.refs, [first, ...allParts(mv)])),
        diskLine(diskRefs(mv, 'movie'), { again: () => diskRefs(mv, 'movie'), name: mv.title, version: mv.versions.length > 1 ? v.resolution || v.label || '' : '' }))),
    collectionNext(col, mv),
    mv.versions.length > 1 && section('versions', mv.versions.map((ver, n) => versionRow(ver, n))),
    mv.extras.length > 0 && section('extras', mv.extras.map(extraRow)),
    subs.length > 0 && h('section', { class: 'dsec' }, h('h2', {}, 'subtitles'),
      h('div', { class: 'chips' }, subs.map(s => h('span', { class: 'chip' + (s.loadable ? '' : ' off'), title: s.loadable ? null : 'This format cannot be shown in the browser' }, subLabel(s))))),
    sourceSection(mv.refs)
  ]
}

// Where the film was left, and in how many parts it comes: "resume 1:02:10 · 48 min left · 8 parts"
function movieState (mv) {
  const p = mv.progress
  const line = resumeLine(p)
  const n = mv.versions[0]?.parts.length || 0
  const words = [line, n > 1 && plural(n, 'part')].filter(Boolean).join(' · ')
  return [
    words && h('p', { class: 'small' }, words),
    line && p.d > 0 && h('div', { class: 'meter', 'aria-hidden': 'true' }, h('i', { style: { width: (Math.min(1, p.t / p.d) * 100).toFixed(1) + '%' } }))
  ].filter(Boolean)
}
function collectionNext (col, mv) {
  const next = col && col.movies[col.movies.indexOf(mv) + 1]
  return next && col.movies.includes(mv) && h('p', { class: 'nextin' }, 'next in ' + col.name + ': ', h('a', { class: 'link', href: href.movie(next.id), data: { k: 'next-movie' } }, next.title), next.year ? ' · ' + next.year : '')
}

// the corner of a row that stands for one version: a film's, an episode's, another recording
const rowCorner = (v, k, name) => ({ ...itemCorner({ versions: [v] }, 'movie', { rs: v.parts, version: versionWord(v) }), k, name, row: true })

function versionRow (ver, n) {
  const r = ver.parts[0]
  const label = versionLine(ver)
  const corner = rowCorner(ver, 'v:' + key(r.h, r.i), label)
  return withCorner(h('div', { class: 'row', data: { ref: key(r.h, r.i) } },
    h('div', { class: 'ficon video' }, icon('video')),
    h('div', { class: 'rmain' },
      h('a', { class: 'rt', href: href.torrent(r.h, r.i), onclick: rememberOrigin, data: { k: 'v:' + key(r.h, r.i) } }, label),
      h('div', { class: 'rs' }, h('span', {}, fmtBytes(ver.size)), ver.parts.length > 1 && h('span', {}, plural(ver.parts.length, 'part')), n === 0 && h('span', {}, 'default'), h('span', {}, nameOf(r.h)), !acts(r.h) && h('span', {}, badgeFor({ refs: ver.parts })), diskWord(corner.refs(), true), srcOf([r.h]),
        healthMark(r.h, { need: versionNeed(ver), num: true, share: true, onDisk: !!refMark(r.h, r.i) }))),
    h('div', { class: 'ract' }, acts(r.h)
      ? [ib('link', 'Share ' + label, () => openShare(r.h, r.i), { tip: 'Share link' }),
          ib('download', 'Download ' + label, () => saveFile(r.h, r.i), { tip: 'Download' })]
      : addButton(ver.parts, 'btn sec sm'))), corner)
}

function extraRow (x) {
  const f = (lib.get(x.ref.h) || merged().byHash?.get(x.ref.h))?.files?.[x.ref.i]
  return h('div', { class: 'row', data: { ref: key(x.ref.h, x.ref.i) } },
    h('div', { class: 'ficon video', ...artProps(f?.th) }, !f?.th && icon('video')),
    h('div', { class: 'rmain' },
      h('a', { class: 'rt', href: href.torrent(x.ref.h, x.ref.i), onclick: rememberOrigin, data: { k: 'x:' + key(x.ref.h, x.ref.i) } }, x.title),
      h('div', { class: 'rs' }, h('span', {}, EXTRA_LABEL[x.type] || 'extra'), f?.m.dur && h('span', {}, fmtDuration(f.m.dur)))))
}

function sourceSection (refs) {
  const hashes = [...new Set(refs.map(r => r.h))]
  return section('source', hashes.map(hh => {
    const e = lib.get(hh) || merged().byHash?.get(hh)
    return h('div', { class: 'row' },
      h('div', { class: 'ficon' }, icon('folder')),
      h('div', { class: 'rmain' },
        h('a', { class: 'rt', href: href.torrent(hh) }, e?.n || hh.slice(0, 12)),
        h('div', { class: 'rs' }, e?.size && h('span', {}, fmtBytes(e.size)), h('span', { class: 'mono' }, hh.slice(0, 12)), !acts(hh) && h('span', {}, 'on ' + badgeFor({ refs: [{ h: hh }] })))))
  }))
}

function collectionView (c, id) {
  const col = find(c, 'collection', id)
  if (!col) return notFound('collection', id, { href: href.list('movies', { f: 'collections' }), label: 'collections' })
  return [
    h('a', { class: 'back', href: href.list('movies', { f: 'collections' }) }, icon('back'), ' collections'),
    h('h1', { class: 'display' }, col.name),
    h('p', { class: 'small' }, plural(col.movies.length, 'movie')),
    h('div', { class: 'grid pt gap-top' }, col.movies.map(movieTile))
  ]
}

/* ---- shows ---- */

function showsView (c, query) {
  const st = listState('shows', query)
  const look = mediaLook('shows')
  const nf = noDetails('shows')
  const tabs = st.tabs.filter(t => t === st.tab || (t === 'look' ? look.length : t === 'nf' ? nf.length : true))
  listNav('shows', { ...st, tabs, sorts: st.tab === 'look' || st.tab === 'nf' ? [] : st.sorts }, { look: lookTab(look), nf: missingTab(nf.length) })
  if (st.tab === 'look') return lookList(look)
  if (st.tab === 'nf') return noDetailsList('shows', nf)
  const list = sortItems(filterItems(c.shows, { unwatched: st.tab === 'unwatched' }), st.sort)
  return [heading(st.tab === 'unwatched' ? 'unwatched' : 'shows', list.length), st.tab === 'all' && lookNote('shows', look), st.tab === 'all' && missingNote('shows', nf), list.length ? h('div', { class: 'grid pt' }, list.map(showTile)) : empty('No shows.'), mediaFooter()]
}

function showView (c, id, season) {
  const s = find(c, 'show', id)
  if (!s) return notFound('show', id, { href: href.list('shows'), label: 'shows' })
  const n = s.seasons.some(x => x.n === season) ? season : defaultSeason(s)
  const cur = s.seasons.find(x => x.n === n)
  if (s.seasons.length > 1) renderSubnav(s.seasons.map(x => ({ label: seasonLabel(s, x.n), href: href.show(s.id, x.n), on: x.n === n })))
  // resume and "N unwatched" from the library's own episodes when it holds some (sources.js ownShow)
  const own = remoteOnly(s.refs) ? s : ownShow(s, find(localCat(), 'show', s.id))
  const next = onDeck({ movies: [], shows: [own] }, 0)[0]
  const target = next?.ref || own.episodes[0]?.versions[0].parts[0]
  const playLabel = next ? (next.next ? 'play ' : 'resume ') + episodeCode(next.item) : 'play'
  S.next = target && acts(target.h) ? [target] : []
  // marked watched: only what the library holds (an episode only on another bridge cannot be)
  const mine = s.episodes.filter(ep => allParts(ep).some(r => acts(r.h)))
  const seen = mine.every(ep => ep.watched)
  return [
    h('a', { class: 'back', href: href.list('shows') }, icon('back'), ' shows'),
    h('section', { class: 'detail' },
      dartOf({ th: s.th, own: s.ownTh, seed: s.id, title: s.title, year: tileYear(s), kind: 'show' }),
      h('div', { class: 'dmain' },
        h('h1', { class: 'display' }, s.title),
        h('p', { class: 'small' }, showLine(lineItem(s)) + (own.counts.unwatched && !own.watched ? ` · ${own.counts.unwatched} unwatched` : '')),
        srcLine(hashesOf(s)),
        mediaAbout('show', s),
        ...showState(own),
        h('div', { class: 'actions' },
          target && h('button', { class: 'btn', type: 'button', data: { k: 'play', padStart: '' }, onclick: () => playRef(target) }, [icon('play'), playLabel]),
          remoteOnly(s.refs) ? addButton(s.refs) : h('button', { class: 'btn sec', type: 'button', data: { k: 'watched' }, onclick: () => setWatchedAll(mine.flatMap(allParts), !seen) }, seen ? 'mark unwatched' : 'mark watched'),
          target && pluginItemActions(s.refs, [target, ...s.episodes.flatMap(allParts)])))),
    next && !remoteOnly(s.refs) && nextUp(s, next),
    cur && seasonSection(s, cur),
    s.extras.length > 0 && section('extras', s.extras.map(extraRow)),
    sourceSection(s.refs)
  ]
}

// "4 of 10 watched" and its meter
function showState (s) {
  const line = watchedLine(s)
  return line ? [h('p', { class: 'small' }, line), h('div', { class: 'meter', 'aria-hidden': 'true' }, h('i', { style: { width: (watchedShare(s) * 100).toFixed(1) + '%' } }))] : []
}
// The episode to watch next, above the seasons: it may be in a season not shown
function nextUp (s, next) {
  return h('section', { class: 'dsec nextup' }, h('h2', {}, next.next ? 'next up' : 'continue'), h('div', { class: 'list' }, episodeRow(s, next.item)))
}
function seasonSection (s, cur) {
  // marked only what the library holds; a season wholly on another bridge offers no mark
  const mine = cur.episodes.filter(ep => allParts(ep).some(r => acts(r.h)))
  const all = mine.every(ep => ep.watched)
  const label = seasonLabel(s, cur.n)
  const disk = diskLine(diskRefs(s, 'show', cur.n), { name: s.title + ', ' + label.replace(/ · \d+$/, ''), noun: 'episode' })
  return h('section', { class: 'dsec' },
    h('div', { class: 'dsec-h' }, h('h2', {}, label),
      mine.length > 0 && h('button', { class: 'link', type: 'button', data: { k: 'season-w:' + cur.n }, onclick: () => setWatchedAll(mine.flatMap(allParts), !all) }, all ? 'mark ' + label.replace(/ · \d+$/, '') + ' unwatched' : 'mark ' + label.replace(/ · \d+$/, '') + ' watched')),
    disk,
    h('div', { class: 'list' }, cur.episodes.map(ep => episodeRow(s, ep, !!disk))))
}

// lined: under the season's disk line, so its own word says only what that does not
function episodeRow (s, ep, lined = false) {
  const v = ep.versions[0]
  const r = ep.progress?.ref || v.parts[0]
  const title = episodeTitle(ep)
  const p = ep.progress
  const bar = p && p.d > 0 ? p.t / p.d : 0
  const corner = rowCorner(v, 'ep:' + ep.id, s.title + ', ' + episodeCode(ep))
  return withCorner(h('div', { class: 'row eprow' + (ep.watched ? ' seen' : ''), data: { ref: key(r.h, r.i) } },
    h('div', { class: 'ficon video', ...artProps(ep.th, s.id + ep.id) }),
    h('div', { class: 'rmain' },
      h('a', { class: 'rt', href: href.torrent(r.h, r.i), onclick: rememberOrigin, data: { k: 'ep:' + ep.id } }, title),
      h('div', { class: 'rs' },
        ep.dur && h('span', {}, fmtDuration(ep.dur)),
        v.resolution && h('span', {}, v.resolution),
        ep.versions.length > 1 && h('span', {}, plural(ep.versions.length, 'version')),
        ep.watched ? h('span', { class: 'tick' }, icon('check'), ' watched') : p && h('span', {}, fmtRemaining(p.t, p.d)),
        diskWord(corner.refs(), !lined))),
    acts(r.h) && h('div', { class: 'ract' },
      ib(ep.watched ? 'check' : 'circle', (ep.watched ? 'Mark unwatched: ' : 'Mark watched: ') + title, () => setWatchedAll(allParts(ep), !ep.watched), { tip: ep.watched ? 'Mark unwatched' : 'Mark watched', cls: ep.watched ? 'on' : '', data: { k: 'w:' + ep.id } }),
      ib('edit', 'Identify ' + title, () => identify(v.parts[0]), { tip: 'Identify', data: { k: 'id:' + ep.id } })),
    bar > 0 && h('div', { class: 'bar' }, h('i', { style: { width: (bar * 100).toFixed(1) + '%' } }))), corner)
}

/* ---- music ---- */

function musicView (c, query) {
  const st = listState('music', query)
  const look = mediaLook('music')
  const nf = noDetails('music')
  const tabs = st.tabs.filter(t => t === st.tab || (t === 'look' ? look.length : t === 'nf' ? nf.length : t === 'share' ? sharers(netList()).length : true))
  listNav('music', { ...st, tabs, sorts: ['look', 'nf', 'playlists', 'share'].includes(st.tab) ? [] : st.sorts }, { share: SHARING_TEXT.tab, look: lookTab(look), nf: missingTab(nf.length) })
  if (st.tab === 'look') return lookList(look)
  if (st.tab === 'nf') return noDetailsList('music', nf)
  if (st.tab === 'playlists') return playlistsView()
  if (st.tab === 'share') return shareView()
  if (st.tab === 'albums') {
    const list = sortItems(c.albums, st.sort)
    return [heading('albums', list.length, shuffleAll()), lookNote('music', look), missingNote('music', nf), list.length ? h('div', { class: 'grid sq' }, list.map(al => albumTile(al))) : empty('No music.'), mediaFooter()]
  }
  const list = sortItems(c.artists, st.sort === 'year' ? 'title' : st.sort)
  return [heading('artists', list.length, shuffleAll()), lookNote('music', look), missingNote('music', nf), list.length ? h('div', { class: 'grid sq' }, list.map(artistTile)) : empty('No music.'), mediaFooter()]
}

// Play an album, an artist or all the music. play goes from the first song in order, so it turns shuffle off.
// own: the songs of an album only another bridge has; playing one adds its torrent to the library.
function playSongs (ctx, shuffle, own = null) {
  const song = PO.firstOf(own?.map(r => ({ ...r, id: key(r.h, r.i) })) || songsOf(localCat(), ctx), newSeed(), shuffle)
  if (!song) return
  lib.setPref('shuffle', shuffle ? 1 : null)
  playRef(song, { fromStart: true, order: orderFrom(ctx, song) })
}
const playButtons = (ctx, own, play = shuffle => playSongs(ctx, shuffle, own)) => [
  h('button', { class: 'btn', type: 'button', data: { k: 'play', padStart: '' }, onclick: () => play(false) }, [icon('play'), 'play']),
  h('button', { class: 'btn sec', type: 'button', data: { k: 'shuffle' }, onclick: () => play(true) }, [icon('shuffle'), 'shuffle'])
]
// The library's own music: nothing to offer while the view shows only another bridge's
const shuffleAll = () => !remoteFilter() && localCat().albums.length > 0 && h('span', { class: 'acts' },
  h('button', { class: 'btn sec sm', type: 'button', data: { k: 'shuffle-all' }, onclick: () => playSongs('music', true) }, [icon('shuffle'), 'shuffle all']))

function artistView (c, id) {
  const a = find(c, 'artist', id)
  if (!a) return notFound('artist', id, { href: href.list('music'), label: 'music' })
  return [
    h('a', { class: 'back', href: href.list('music') }, icon('back'), ' music'),
    h('h1', { class: 'display' }, a.name),
    h('p', { class: 'small' }, plural(a.albums.length, 'album')),
    h('div', { class: 'actions' }, find(localCat(), 'artist', id) && playButtons('artist:' + id), addAllButton(a, a.name)),
    h('div', { class: 'grid sq gap-top' }, a.albums.map(al => albumTile(al))),
    ...appearsOn(a)
  ]
}

// compilations with a track of theirs
const appearsOn = a => a.appearsOn?.length ? [h('section', { class: 'shelf' }, heading('appears on', a.appearsOn.length), h('div', { class: 'grid sq' }, a.appearsOn.map(al => albumTile(al))))] : []

function albumView (c, id) {
  const al = find(c, 'album', id)
  if (!al) return notFound('album', id, { href: href.list('music', { f: 'albums' }), label: 'albums' })
  const first = al.tracks[0]?.ref
  return [
    h('a', { class: 'back', href: href.artist(al.artistId) }, icon('back'), ' ', h('span', { class: 'nm' }, al.artist)),
    h('section', { class: 'detail album' },
      dartOf({ th: al.th, seed: al.id, title: al.title, year: al.year, kind: 'album' }),
      h('div', { class: 'dmain' },
        h('h1', { class: 'display' }, al.title),
        h('p', { class: 'small' }, albumLine(lineItem(al))),
        srcLine(hashesOf(al)),
        first && healthLine(first.h, { local: !!refMark(first.h, first.i) }),
        first && whyNotLine(first.h),
        mediaAbout('album', al),
        h('div', { class: 'actions' },
          first && playButtons('album:' + al.id, al.tracks.map(t => t.ref)),
          first && addAllButton(al, al.title),
          first && remoteOnly(al.refs) && addButton(al.refs),
          first && !remoteOnly(al.refs) && h('button', { class: 'btn sec', type: 'button', data: { k: 'share' }, onclick: () => openShare(first.h, null) }, [icon('share'), 'share']),
          first && !remoteOnly(al.refs) && h('button', { class: 'btn sec', type: 'button', data: { k: 'identify' }, onclick: () => identifyAudio(al.refs, albumFields(al)) }, 'edit')),
        diskLine(diskRefs(al, 'album'), { name: al.title, noun: 'track' }))),
    ...al.discs.map(d => section(al.discs.length > 1 && discLabel(al, d), d.tracks.map(t => trackRow(al, t)))),
    al.versions?.length > 1 && section('other versions', al.versions.slice(1).map(albumVersionRow))
  ]
}

function trackRow (al, t) {
  const other = trackArtist(t, al)
  return h('div', { class: 'row trk', data: { ref: key(t.ref.h, t.ref.i) } },
    h('span', { class: 'num' }, t.track ?? ''),
    h('div', { class: 'rmain' },
      h('button', { class: 'rt', type: 'button', title: 'Play from here', data: { k: 't:' + key(t.ref.h, t.ref.i) }, onclick: () => playFile(t.ref.h, t.ref.i) }, t.title),
      other && h('div', { class: 'rs' }, h('span', {}, other))),
    h('time', { class: 'dur' }, t.dur ? fmtTime(t.dur) : ''),
    rowMenuBtn(t))
}

// Another recording of the album (a format, a torrent): playing it makes it the one the album shows.
function albumVersionRow (v) {
  const r = v.parts[0]
  const corner = rowCorner(v, 'av:' + key(r.h, r.i), albumVersionLine(v))
  return withCorner(h('div', { class: 'row' },
    h('div', { class: 'ficon audio' }, icon('audio')),
    h('div', { class: 'rmain' },
      h('button', { class: 'rt', type: 'button', data: { k: 'av:' + key(r.h, r.i) }, onclick: () => playFile(r.h, r.i) }, albumVersionLine(v)),
      h('div', { class: 'rs' }, h('span', {}, fmtBytes(v.size)), h('span', {}, nameOf(r.h)), !acts(r.h) && h('span', {}, badgeFor({ refs: v.parts })), diskWord(corner.refs(), true), srcOf([r.h])))), corner)
}

/* ---- playlists (listview.js: what is said and drawn of one; library.js keeps them) ---- */

// rows: a list's rows (rowsOf), until the library or a linked one changes. held: the row being moved, { id, entry, row, from, at, by, y }
// was: list id -> its songs when the order's ids were last looked at; rev: when that was; edit: the change being made
const LV = { key: null, rows: new Map(), held: null, pressing: false, was: new Map(), rev: null, edit: null, gone: new Map() }
const LIST_CTX = 'playlist:' // + its id: where an order's songs come from (playorder.js)
const listRev = () => [SRC.loud, SRC.seen, listsKey(), PL.rev, BI.rev, MI.rev].join('|')
function listRows (id) {
  const k = listRev()
  if (LV.key !== k) { LV.key = k; LV.rows.clear() }
  if (!LV.rows.has(id)) LV.rows.set(id, rowsOf(lib.playlist(id)?.songs || [], { mine: localCat(), whole: wholeCat(), entry: hh => lib.get(hh) }))
  return LV.rows.get(id)
}
function mosaicOf (rows, name, cls) {
  const pics = mosaic(rows)
  if (!pics.length) return h('div', { class: cls + ' mosaic none', 'aria-hidden': 'true' }, h('span', {}, letterOf(name)))
  if (pics.length === 1) return h('div', { class: cls, ...artProps(pics[0].th, pics[0].id) })
  return h('div', { class: cls + ' mosaic' }, pics.map(p => h('div', { class: 'pic', ...artProps(p.th, p.id) })))
}
const songsInList = id => songsOfRows(listRows(id), r => inReach({ h: r.h, i: r.i, q: true }, false) === true)
function playList (id, shuffle) {
  const song = PO.firstOf(songsInList(id), newSeed(), shuffle)
  if (!song) return toast('No song of this playlist can be played now.', 'bad')
  lib.setPref('shuffle', shuffle ? 1 : null)
  S.start.set(key(song.h, song.i), 0)
  playEntry(id, song)
}
function playEntry (id, { id: entry, h: hh, i }) {
  followLists()
  LV.was.set(id, lib.playlist(id)?.songs || [])
  playFile(hh, i, orderFrom(LIST_CTX + id, { id: entry, h: hh, i }))
}
// A list that plays has changed: its entries may have other ids now (listview.js idsAfter). Before anything reads the order.
function followLists () {
  const rev = listRev()
  if (LV.rev === rev) return
  LV.rev = rev
  const was = LV.was
  LV.was = new Map()
  DO.rename(S, ctx => {
    if (!ctx.startsWith(LIST_CTX)) return null
    const id = ctx.slice(LIST_CTX.length)
    const now = lib.playlist(id)?.songs || []; const before = was.get(id) || now
    LV.was.set(id, now)
    if (before.length === now.length && before.every((s, n) => s.h === now[n].h && s.i === now[n].i)) return null
    const ids = idsAfter(before, now, LV.edit?.id === id ? LV.edit : null, () => spareNo(newSeed()))
    LV.edit = null
    LV.gone = ids
    if (listed.ctx === ctx) listed = { ...listed, rev: null, songs: listed.songs.map(s => ({ ...s, id: ids.get(s.id) ?? s.id })) }
    return ids
  })
}
const waitingNote = () => { const line = waitingLine(lib.playlistState().waiting); return line && h('p', { class: 'notice' }, line) }

// The user's own, whatever library the views are narrowed to
function playlistsView () {
  const lists = lib.playlists()
  return [
    heading('playlists', lists.length),
    waitingNote(),
    h('div', { class: 'grid sq' },
      h('div', { class: 'tile sq newlist' }, h('button', { class: 'ptile', type: 'button', data: { k: 'newlist' }, onclick: () => newPlaylist() },
        h('div', { class: 'art' }, icon('plus')), h('div', { class: 't' }, 'new playlist'))),
      lists.map(l => {
        const rows = listRows(l.id)
        return h('div', { class: 'tile sq' }, h('a', { href: href.playlist(l.id), data: { k: 'pl:' + l.id } },
          mosaicOf(rows, l.name, 'art'), h('div', { class: 't', dir: 'auto' }, l.name), h('div', { class: 's' }, listLine(rows))))
      }))
  ]
}

function playlistView (id) {
  const back = h('a', { class: 'back', href: href.list('music', { f: 'playlists' }) }, icon('back'), ' playlists')
  const l = lib.playlist(id)
  if (!l) return [back, h('h1', { class: 'display' }, 'playlist'), empty(PLAYLIST_TEXT.gone)]
  const rows = listRows(id)
  return [
    back,
    h('section', { class: 'detail album' },
      mosaicOf(rows, l.name, 'dart sq'),
      h('div', { class: 'dmain' },
        h('h1', { class: 'display', dir: 'auto' }, l.name),
        h('p', { class: 'small' }, listLine(rows)),
        waitingNote(),
        h('div', { class: 'actions' },
          rows.some(plays) && playButtons(null, null, shuffle => playList(id, shuffle)),
          h('button', { class: 'btn sec', type: 'button', data: { k: 'pl-rename' }, onclick: () => renameList(id) }, 'rename'),
          // data-pad="no": what is lost for good is the owner's own press, never a remote's
          h('button', { class: 'btn sec', type: 'button', data: { k: 'pl-delete', pad: 'no' }, onclick: () => deleteList(id) }, 'delete')))),
    rows.length > 0 && h('div', { class: 'list plist' }, rows.map(r => playlistRow(l, r)))
  ]
}
function playlistRow ({ id, name, songs }, r) {
  const { artist, album } = r
  const note = rowNote(r, r.state === 'far' ? badgeFor({ refs: [r] }) : '')
  const row = h('div', { class: 'row trk pl' + (plays(r) ? '' : ' gone') + (marks().on ? ' marked' : ''), data: { ref: key(r.h, r.i), entry: r.id } },
    h('button', { class: 'ib grip', type: 'button', 'aria-label': 'Move ' + r.title, title: 'Drag to move', data: { k: 'grip:' + r.id }, onkeydown: ev => gripPressed(ev, id, r, row), onpointerdown: ev => dragRow(ev, id, r, row), onblur: gripLeft }, icon('grip')),
    h('span', { class: 'num' }, r.at + 1),
    h('div', { class: 'ficon audio', ...artProps(album?.th, album?.id) }, !album?.th && icon('audio')),
    h('div', { class: 'rmain' },
      plays(r)
        ? h('button', { class: 'rt', type: 'button', dir: 'auto', title: 'Play from here', data: { k: 't:' + r.id }, onclick: () => playEntry(id, r) }, r.title)
        : h('span', { class: 'rt', dir: 'auto' }, r.title),
      h('div', { class: 'rs' }, artist && h('span', { dir: 'auto' }, artist), note && h('span', {}, note),
        // data-pad="no", as addButton: bringing a torrent into the library is the owner's own press
        r.state === 'gone' && h('button', { class: 'link', type: 'button', 'aria-label': 'add back the torrent of ' + r.title, data: { k: 'back:' + r.id, pad: 'no' }, onclick: () => addBack(r.h) }, 'add it back'))),
    album ? h('a', { class: 'al', href: href.album(album.artistId, album.id), data: { k: 'al:' + r.id } }, album.title) : h('span', { class: 'al' }),
    srcCell([r.h]),
    h('time', { class: 'dur' }, r.dur ? fmtTime(r.dur) : ''),
    rowMenuBtn({ title: r.title, ref: { h: r.h, i: r.i } }, {
      kind: 'song',
      plays: plays(r),
      album: !!album,
      artist: !!album,
      list: { name, first: r.at === 0, last: r.at === songs.length - 1 },
      acts: {
        'list-add': () => chooseList([{ h: r.h, i: r.i, title: r.title, artist }], r.title),
        'go-album': () => { location.hash = href.album(album.artistId, album.id) },
        'go-artist': () => { location.hash = href.artist(album.artistId) },
        'move-up': () => moveEntry(id, r.id, -1),
        'move-down': () => moveEntry(id, r.id, 1),
        'list-remove': () => dropEntry(id, r.id)
      }
    }, 'm:' + r.id))
  return row
}
// By its id, not its place: the list may have changed since the menu was opened.
const entryNow = (id, entry) => listRows(id).find(r => r.id === entry)
async function moveEntry (id, entry, d) {
  const r = entryNow(id, entry)
  if (!r) return refreshSection(true)
  const res = await changeList(id, lib.moveInPlaylist(id, r, r.at + d), { from: r.at, to: r.at + d })
  if (res.ok) say(`${r.title}: ${r.at + d + 1} of ${listRows(id).length}`)
}
async function dropEntry (id, entry) {
  const r = entryNow(id, entry)
  if (!r) return refreshSection(true)
  const { name, songs } = lib.playlist(id)
  const res = await changeList(id, lib.removeFromPlaylist(id, [r]), { out: [r.at] })
  if (!res.ok) return
  followLists()
  const as = LV.gone.get(r.id) // the song may still play: brought back, it is this entry again
  toast(`Removed ${isolate(r.title)} from ${isolate(name)}`, '', { label: 'undo', run: () => changeList(id, lib.addToPlaylist(id, [songs[r.at]], r.at), { in: r.at, as }) })
  if (pageRoute().id !== id) return
  const next = listRows(id)[Math.min(r.at, listRows(id).length - 1)] // the row went with the focus
  ;((next && byFocusKey('k:m:' + next.id)) || view).focus({ preventScroll: true })
}
// The info-hash is enough, as in a share link: its page fetches the list of files, and the row plays once that is known.
function addBack (hh) {
  if (bringBack(hh, { lib, refused: refusedNew, trackers: libraryTrackers(null, []) })) location.hash = href.torrent(hh)
}

/* moving a row: by the grip, dragged or with the keyboard (listview.js gripKey) */
document.addEventListener('pointerdown', () => { LV.pressing = true }, true)
for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, () => setTimeout(() => { LV.pressing = false; if (LV.held?.left) dropRow(false) }), true)
// The focus left a row picked up with the keyboard: it goes back. Pressed away, only once that press has done what it was
// for: the rows are drawn again, and a button that is gone by then is never clicked.
function gripLeft () {
  if (LV.held?.by !== 'keys') return
  if (LV.pressing) LV.held.left = true; else dropRow(false)
}
// The others go round it: a row taken out of the page, even for a moment, loses the focus and the pointer.
function shiftRow (row, to) {
  let at = [...row.parentElement.children].indexOf(row)
  for (; at < to; at++) row.before(row.nextElementSibling)
  for (; at > to; at--) row.after(row.previousElementSibling)
}
function gripPressed (ev, id, r, row) {
  const m = LV.held
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return
  const to = gripKey(ev.key, m, { at: r.at, n: row.parentElement.children.length, name: r.title })
  if (!to) return
  ev.stopPropagation() // the player's own keys are the same ones
  if (ev.key !== 'Tab') ev.preventDefault()
  if (!m) { LV.held = { id, entry: r, row, by: 'keys', ...to.held }; row.classList.add('held') } else if (to.held) {
    m.at = to.held.at
    if (to.act === 'move') { shiftRow(row, m.at); row.scrollIntoView({ block: 'nearest' }) }
  } else dropRow(to.act === 'drop')
  say(to.say)
}
function dragRow (ev, id, r, row) {
  if (ev.button !== 0 || !ev.isPrimary || LV.held) return
  const grip = ev.currentTarget
  const m = LV.held = { id, entry: r, row, from: r.at, at: r.at, by: 'pointer', y: ev.clientY }
  row.classList.add('held')
  grip.setPointerCapture(ev.pointerId)
  const over = new AbortController()
  const end = keep => {
    over.abort()
    if (LV.held !== m) return
    if (m.at !== m.from) say(keep ? `${r.title}: ${m.at + 1} of ${row.parentElement?.children.length ?? m.at + 1}` : r.title + ' put back')
    dropRow(keep)
  }
  grip.addEventListener('pointermove', e => { if (e.pointerId === ev.pointerId) m.y = e.clientY }, { signal: over.signal })
  grip.addEventListener('pointerup', e => { if (e.pointerId === ev.pointerId) end(true) }, { signal: over.signal })
  grip.addEventListener('lostpointercapture', () => end(false), { signal: over.signal })
  const follow = () => {
    if (LV.held !== m) return over.abort()
    if (!row.isConnected) return end(false)
    const band = padBand()
    const by = m.y < band.top + 40 ? -10 : m.y > band.bottom - 40 ? 10 : 0
    if (by) scrollBy({ top: by, behavior: 'instant' })
    for (;;) {
      const up = row.previousElementSibling?.getBoundingClientRect(); const down = row.nextElementSibling?.getBoundingClientRect()
      const d = up && m.y < up.top + up.height / 2 ? -1 : down && m.y > down.top + down.height / 2 ? 1 : 0
      if (!d) break
      shiftRow(row, m.at += d)
    }
    requestAnimationFrame(follow)
  }
  requestAnimationFrame(follow)
}
// keep: it stays where it is now; else it returns to where it was
async function dropRow (keep) {
  const m = LV.held
  if (!m) return
  LV.held = null
  m.row.classList.remove('held')
  if (keep && m.at !== m.from) await changeList(m.id, lib.moveInPlaylist(m.id, { at: m.from, h: m.entry.h, i: m.entry.i }, m.at), { from: m.from, to: m.at })
  else {
    if (m.row.isConnected) shiftRow(m.row, m.from) // a dialog the press opened keeps the page from being drawn again
    refreshSection(true)
  }
}
addEventListener('hashchange', () => { LV.held = null })

// Every change to a list: a refusal is said in its own words, and the page shows what is so now. edit: as idsAfter has it.
async function changeList (id, change, edit = null) {
  followLists() // what changed before this
  LV.edit = edit && { id, ...edit }
  const res = await change
  if (res.ok) lib.flush(); else toast(res.text, 'bad') // at once: a page closed in the next moment would lose it
  refreshSection(true)
  return res
}
function askListName (title, value, label, run) {
  const name = h('input', { id: 'pl-name-q', type: 'text', value, maxlength: PLAYLIST_LIMITS.name, autocomplete: 'off' })
  const go = () => run(name.value)
  const close = confirmBox(title, [h('label', { class: 'field', for: 'pl-name-q' }, 'name ', name)], [{ label, run: go }])
  name.addEventListener('keydown', ev => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); close(); go() } })
  name.focus(); name.select()
}
function newPlaylist (songs = []) {
  askListName('new playlist', '', 'make', async name => {
    const res = await changeList(null, lib.createPlaylist(name, songs))
    if (!res.ok) return
    if (!songs.length) { location.hash = href.playlist(res.id); return }
    // undo: the whole list, unless its songs are others by now
    sayAdded(res.id, songs, () => { if (sameSongs(lib.playlist(res.id)?.songs || [], songs)) changeList(res.id, lib.deletePlaylist(res.id)); else toast(PLAYLIST_TEXT.moved, 'bad') })
  })
}
const farOf = songs => songs.filter(s => !lib.has(s.h)).length
// Once it is saved, or could not be: then it says that the list is only in memory.
async function sayAdded (id, songs, undo) {
  const { name } = lib.playlist(id); const far = farOf(songs)
  const kept = await lib.playlistKept(id)
  toast(addedWords(songs.length, name, { far, kept }), '', undo && { label: 'undo', run: undo })
}
// Into which list? songs: [{ h, i, title, artist }]; what: their name, a song's, an album's or an artist's
function chooseList (songs, what) {
  if (!songs.length) return
  const row = (k, pic, name, line, why, run) => h('div', { role: 'listitem' },
    h('button', { class: 'cand', type: 'button', 'aria-disabled': why ? 'true' : null, data: { k }, onclick: () => { if (why) return; close(); run() } }, pic,
      h('span', { class: 'ct' }, h('span', { class: 'cn', dir: 'auto' }, name), (why || line) && h('span', { class: 'csub' }, why || line))))
  const far = farLine(farOf(songs), songs.length); const over = newWhy(songs.length)
  const close = modal(h('h3', {}, 'add to playlist'),
    h('p', { class: 'small', dir: 'auto' }, what + (songs.length > 1 ? ' · ' + plural(songs.length, 'song') : '')),
    far && h('p', { class: 'small' }, far),
    h('div', { class: 'cands', role: 'list' },
      row('add:new', h('span', { class: 'cph sq' }, icon('plus')), 'new playlist…', '', over, () => newPlaylist(songs)),
      chooserRows(lib.playlists().map(l => ({ ...l, songs: listRows(l.id) })), songs).map(l => row('add:' + l.id, mosaicOf(listRows(l.id), l.name, 'cph sq'), l.name, l.line, l.why, () => addTo(l.id, songs)))),
    h('div', { class: 'foot' }, h('span', {}), h('button', { class: 'btn sm sec', type: 'button', onclick: () => close() }, 'cancel')))
}
function addTo (id, songs) {
  const l = lib.playlist(id)
  if (!l) return toast(PLAYLIST_TEXT.gone, 'bad')
  const put = async list => {
    if (!(await changeList(id, lib.addToPlaylist(id, list))).ok) return
    const refs = addedRefs(lib.playlist(id)?.songs || [], list)
    sayAdded(id, list, refs && (() => changeList(id, lib.removeFromPlaylist(id, refs), { out: refs.map(r => r.at) })))
  }
  const fresh = newOnes(l.songs, songs)
  const ask = askTwice(songs, fresh, PLAYLIST_LIMITS.songs - l.songs.length)
  if (!ask) return put(songs)
  confirmBox('add to ' + isolate(l.name) + '?', [h('p', {}, ask.text)], [ask.rest && { label: ask.rest, quiet: true, run: () => put(fresh) }, ask.all && { label: ask.all, run: () => put(songs) }].filter(Boolean))
}
const addAllButton = (item, name) => h('button', { class: 'btn sec', type: 'button', data: { k: 'add-all' }, onclick: () => chooseList(songsOfItem(item), name) }, 'add to playlist…')

const renameList = id => askListName('rename playlist', lib.playlist(id)?.name || '', 'rename', name => changeList(id, lib.setPlaylistName(id, name)))
function deleteList (id) {
  const l = lib.playlist(id)
  if (!l) return refreshSection(true)
  confirmBox('delete playlist?', [h('p', { dir: 'auto' }, l.name), h('p', {}, 'It goes from every browser that shares this library. Its songs stay in the library.')], [{
    label: 'delete',
    danger: true,
    padNo: true,
    run: async () => {
      const res = await lib.deletePlaylist(id)
      if (!res.ok) return toast(res.text, 'bad')
      lib.flush()
      toast('Playlist deleted')
      if (pageRoute().id !== id) return
      putPage(href.list('music', { f: 'playlists' })) // back does not lead to a page that is gone
      route()
      view.focus({ preventScroll: true })
    }
  }])
}

/* ---- books: to read, to listen to (the section's address is #/audiobooks) ---- */

function booksView (c, query) {
  const st = listState('audiobooks', query)
  // the library's own books (one only another bridge has cannot be edited), and none while another bridge's are shown
  const look = remoteFilter() ? [] : needLook(localCat().books)
  const pairs = remoteFilter() ? [] : mayBeOne(localCat().books)
  const toLook = look.length + pairs.length
  const nf = noDetails('audiobooks')
  const tabs = st.tabs.filter(t => t === st.tab || (t === 'series' ? c.books.some(b => b.series) : t === 'look' ? toLook : t === 'nf' ? nf.length : true))
  const grouped = st.tab === 'authors' || st.tab === 'series' || st.tab === 'look' || st.tab === 'nf' // in order already: nothing to sort by
  listNav('audiobooks', { ...st, tabs, sorts: grouped ? [] : st.sorts }, { ...TAB_LABEL, look: toLook ? 'needs a look · ' + toLook : 'needs a look', nf: missingTab(nf.length) })
  if (st.tab === 'nf') return noDetailsList('audiobooks', nf)
  if (st.tab === 'look') {
    return [h('div', { class: 'sec-h' }, h('h2', { tabindex: '-1', id: 'look-h', data: { k: 'look-h' } }, 'needs a look'), toLook > 0 && h('span', { class: 'n' }, toLook)),
      toLook ? h('div', { class: 'rows' }, pairs.map((p, n) => pairRow(p, (pairs[n + 1] || pairs[n - 1])?.text)), look.map((b, n) => lookRow(b, look[n + 1] || look[n - 1]))) : empty('Nothing needs a look.')]
  }
  const unshown = st.tab === 'listen' ? 0 : lib.unshownBooks()
  const unshownNote = unshown > 0 && h('p', { class: 'quietline' }, unshownLine(unshown))
  if (!c.books.length) return [heading('books', 0), unshownNote, empty(BOOK_TEXT.none)]
  const grid = list => h('div', { class: 'grid sq' }, list.map(b => bookTile(b)))
  if (grouped) {
    return bookShelves(c.books, st.tab === 'series' ? 'series' : 'author').map(g => h('section', { class: 'shelf' }, heading(g.name, g.books.length), grid(g.books)))
  }
  const form = st.tab === 'read' || st.tab === 'listen' ? st.tab : null
  const list = sortItems(filterItems(c.books, { unwatched: st.tab === 'unfinished', form }), st.sort)
  const going = st.tab === 'all' ? listening(c).slice(0, 6) : []
  return [
    going.length > 0 && shelf('continue', going.map(x => deckTile(x, { sq: true })), { sq: true }),
    heading(TAB_LABEL[st.tab] || 'books', list.length),
    st.tab === 'all' && toLook > 0 && h('p', { class: 'quietline' }, look.length > 0 && (look.length === 1 ? '1 book may be filed wrongly. ' : look.length + ' books may be filed wrongly. '), pairs.length > 0 && mayBeLine(pairs.length),
      h('a', { class: 'link', href: href.list('audiobooks', { f: 'look' }) }, 'have a look')),
    st.tab === 'all' && missingNote('audiobooks', nf),
    unshownNote,
    list.length ? grid(list) : empty(form === 'read' ? BOOK_TEXT.noRead : form ? BOOK_TEXT.noListen : BOOK_TEXT.done),
    h('footer', { class: 'fine' }, (infoOn() ? INFO_TEXT.on : INFO_TEXT.off) + ' ',
      h('button', { class: 'link', type: 'button', data: { k: 'bookinfo' }, onclick: () => { lib.setPref('bookinfo', infoOn() ? 0 : null); wantInfo(); refreshSection(true) } }, infoOn() ? 'turn off' : 'turn on'))
  ]
}

function bookView (c, id) {
  const b = find(c, 'book', id)
  if (!b) return notFound('book', id, { href: href.list('audiobooks'), label: 'books' })
  if (itemOrigin(b, merged().origin).here) BI.info?.first(b.id) // a book only another bridge has is never looked up
  const p = b.progress
  const heard = heardLine(b)
  const said = b.texts && detailsHere(b.texts[0])
  // what the file to read says of itself stands where the recording's own summary would
  const { summary } = bookSummary(said?.about && !b.about?.summary ? { ...b, about: { summary: said.about } } : b)
  const going = p.started && !p.finished
  const here = inDock(b)
  const place = b.forms.listen && resumePlace(b.chapters)
  const refs = bookRefs(b)
  const cur = p.finished ? Infinity : p.started ? markAt(b.marks, p.at, p.t) : -1
  const next = p.finished && nextInSeries(c.books, b)
  const awake = going && !here && awakeAt(b)
  return [
    h('a', { class: 'back', href: href.list('audiobooks') }, icon('back'), ' books'),
    h('section', { class: 'detail album' },
      dartOf({ th: b.th, up: b.up, seed: b.id, title: b.title, kind: 'book' }),
      h('div', { class: 'dmain' },
        h('h1', { class: 'display' }, b.title),
        b.series && h('p', { class: 'edition' }, seriesLine(b)),
        h('p', { class: 'small' }, bookLine(b)),
        said && fileLine(said, b.texts[0].lang) && h('p', { class: 'small' }, fileLine(said, b.texts[0].lang)),
        srcLine(hashesOf({ refs })),
        !b.texts && heard && h('p', { class: 'small' }, heard),
        healthLine(refs[0].h, { local: !!refMark(refs[0].h, refs[0].i) }),
        ...lookupLines('book', b, b.info ? (b.info.from === 'apple' ? 'from Apple Books' : 'from Open Library') : ''),
        b.texts && formsBlock(b),
        !b.texts && going && h('div', { class: 'meter', 'aria-hidden': 'true' }, h('i', { style: { width: (p.done * 100).toFixed(1) + '%' } })),
        h('div', { class: 'actions' },
          b.texts ? null : here && dockOn()
            ? h('button', { class: 'btn', type: 'button', data: { k: 'play', padStart: '' }, onclick: pauseAudio }, [icon('pause'), 'pause'])
            : h('button', { class: 'btn', type: 'button', data: { k: 'play', padStart: '' }, onclick: () => playBook(b) },
              [icon('play'), here ? 'resume' : going ? ['resume', fmtTime(bookTime(b.chapters, place.at, place.t) ?? NaN)].filter(x => x !== '0:00').join(' ') : p.finished ? 'listen again' : 'play']),
          awake != null && awake !== false && h('button', { class: 'btn sec', type: 'button', data: { k: 'awake' }, title: 'Where you were when the sleep timer stopped it: the last time you used a control', onclick: () => { forgetAwake(b); const w = placeAt(b.chapters, awake); playBookAt(b.chapters, w.at, w.t) } }, 'back to ' + fmtTime(awake)),
          going && h('button', { class: 'btn sec', type: 'button', data: { k: 'restart' }, onclick: () => playBook(b, { fromStart: true }) }, b.texts ? 'listen from the start' : 'start over'),
          remoteOnly(refs) ? addButton(refs) : [
            h('button', { class: 'btn sec', type: 'button', data: { k: 'share' }, onclick: () => shareBook(b, refs[0].h) }, [icon('share'), 'share']),
            h('button', { class: 'btn sec', type: 'button', data: { k: 'watched' }, onclick: () => finishBook(b) }, finishHere(b).done ? 'mark unfinished' : 'mark finished'),
            h('button', { class: 'btn sec', type: 'button', data: { k: 'identify' }, onclick: () => editItem('book', b) }, 'edit')],
          b.forms.listen && h('label', { class: 'speed' }, 'speed ', h('select', { class: 'rate', 'aria-label': 'Audiobook speed', data: { k: 'speed' }, onchange: ev => setBookRate(+ev.target.value) },
            rateChoices(bookRate(), BOOK_RATES).map(r => h('option', { value: String(r), selected: r === bookRate() || null }, r + '×'))))),
        diskLine(diskRefs(b, 'book'), { name: b.title, ...(b.texts && { parts: b.forms.listen ? sizesLine(b) : '', without: b.forms.listen ? 'plays and opens without peers' : 'opens without peers' }) }))),
    next && h('p', { class: 'nextin' }, 'next in ' + b.series + ': ', h('a', { class: 'link', href: href.book(next.id) }, next.title), ' · book ' + next.seriesIndex),
    // where it came from is said once, under the title (lookupLines)
    summary && h('section', { class: 'dsec about' }, h('h2', {}, 'summary'), h('p', { class: 'summary' }, summary)),
    b.texts && marksSection({
      files: b.texts.map(t => ({ key: key(t.ref.h, t.ref.i), name: t.title + ' (' + t.ext.toUpperCase() + ')', ...marksAt({ b: t.ref.h, i: t.ref.i }), facts: bookFacts(t) })),
      whole: openMarks,
      open: readMark,
      again: () => refreshSection(true),
      save: k => saveMarks([markedFile(k, b)]),
      clear: k => askClear([markedFile(k, b)])
    }),
    // the pieces a book came in are files, and stay in the files view; only chapters with names are listed
    b.marks.length > 1 && h('section', { class: 'dsec' }, h('details', { class: 'chaps', open: openChapters.has(b.id), ontoggle: ev => { ev.target.open ? openChapters.add(b.id) : openChapters.delete(b.id) } },
      h('summary', { data: { k: 'chapters' } }, plural(b.marks.length, 'chapter')), h('div', { class: 'list' }, b.marks.map((m, n) => markRow(b, b, n, cur))))),
    b.texts?.length > 1 && section('other files', b.texts.slice(1).map(t => otherFile(t, b.texts[0]))),
    b.versions.length > 1 && section('other recordings', b.versions.slice(1).map(v => recordingRow(v))),
    sourceSection(refs)
  ]
}

// Read and heard in one place: a row for each, the one used last with the brighter button, and the line for the whole book.
function formsBlock (b) {
  const t = b.texts[0]
  const facts = bookFacts(t)
  const two = twoPlaces(readAt(t.ref.h, t.ref.i), facts)
  const r = readRow(two ? { ...t, reading: two.reading } : t, { facts, here: !!refMark(t.ref.h, t.ref.i) })
  const l = b.forms.listen && listenRow(b)
  const first = l && (b.last === 'listen' || r.save) ? 'listen' : 'read'
  const p = l && pairOf(b)
  const how = p && bothPlaces(b, p)
  const line = l && wholeLine(b, facts, how?.is === 'same')
  const cls = f => f === first ? 'btn' : 'btn sec'
  const start = f => f === first ? { padStart: '' } : {}
  const row = (f, x, button) => h('div', { class: 'form' }, h('span', { class: 'w' }, f), h('div', { class: 'p' }, x.line, x.small && h('small', {}, x.small), x.other && h('small', {}, x.other)), button)
  const other = p ? '' : langLine(b)
  return [
    h('div', { class: 'two' },
      row('read', { ...r, other: two?.other }, r.save
        ? !remoteOnly([t.ref]) && h('button', { class: cls('read'), type: 'button', data: { k: 'copy', ...start('read') }, onclick: () => saveFile(t.ref.h, t.ref.i) }, r.button)
        : h('a', { class: cls('read'), href: href.read(t.ref.h, t.ref.i), data: { k: 'read', ...start('read') } }, r.button)),
      l && row('listen', l, inDock(b) && dockOn()
        ? h('button', { class: cls('listen'), type: 'button', data: { k: 'play', ...start('listen') }, onclick: pauseAudio }, [icon('pause'), 'pause'])
        : h('button', { class: cls('listen'), type: 'button', data: { k: 'play', ...start('listen') }, onclick: () => playBook(b) }, [icon('play'), l.button]))),
    line && h('div', { class: 'line2', role: 'img', 'aria-label': line.marks.map(m => m.text + ', ' + Math.round(m.at) + ' %').join('; ') },
      h('span', { class: 'tr' }, line.ticks.map(x => h('i', { style: { left: x.toFixed(2) + '%' } }))),
      h('span', { class: 'fill', style: { width: line.fill.toFixed(2) + '%' } }),
      line.gap && h('span', { class: 'fill gap', style: { left: line.gap[0].toFixed(2) + '%', width: line.gap[1].toFixed(2) + '%' } }),
      line.marks.map(m => h('span', { class: ['mk', m.below && 'b', m.side].filter(Boolean).join(' '), style: { left: m.at.toFixed(2) + '%' } }, h('span', {}, m.text)))),
    other && h('p', { class: 'small' }, other),
    ...(p ? pairBlock(b, p, how) : l && !other && !r.save && kept.none.has(key(t.ref.h, t.ref.i)) ? [h('p', { class: 'small' }, PAIR_TEXT.once)] : [])
  ].filter(Boolean)
}

/* ---- a book and its recording: bookpair.js pairs them, bookspan.js reckons, pairkeep.js knows both places ---- */

const pairs = { made: null, get now () { return (pairs.made ??= createPairs({ marks: bookMarks })) } } // bookMarks is made further down
// the recording that is heard: the dock's, else the one the page plays
const heardOf = b => inDock(b) ? versionFor(b, { h: S.play.hash, i: S.play.idx }) : b.versions[0]
const heardNow = b => {
  if (!inDock(b)) return heardTo(b)
  // paused here, and heard on another device meanwhile: that place counts (resumeDock goes there too)
  const fresh = bookAt(S.play.hash, S.play.idx)
  if (fresh && !dockOn() && !(heardBack.pending && backHere()) && lastHeard(fresh.chapters) > (S.play.kept || 0) + 1) return heardTo(fresh.b)
  return { ...heardTo(b), T: bookNow(), started: true, finished: false, ...(dockOn() && { at: nowSec() }) }
}
const pairOf = (b, { t = b.texts[0], facts = bookFacts(t), lang = '' } = {}) => b.forms.listen && canRead(t) ? pairs.now.of(heardOf(b), t.ref, facts, [langCode(lang) || t.lang, b.lang], timingHere(t, facts)) : null
const pairInfo = (b, t = b.texts[0]) => ({ title: t.title || b.title, kind: t.ext.toUpperCase(), sound: b.title })
function bothPlaces (b, p) {
  const r = b.texts[0].reading; const heard = heardNow(b)
  if (r.finished || heard.finished || !(r.started || heard.started) || (heard.started && heard.T == null)) return null
  return compare(p, r.started ? Math.round(r.n > 0 ? Math.min(1, r.c / r.n) * p.n : r.c) : 0, heard.T ?? 0)
}
function pairBlock (b, p, how) {
  const t = b.texts[0]
  const link = (k, label, run) => h('button', { class: 'link', type: 'button', data: { k: 'pair-' + k }, onclick: run }, label)
  const w = furtherWords(how, p, t.reading.c, heardNow(b).T)
  const line = standLine(p)
  const act = { check: () => checkPair(b), answer: () => askPair(b), together: () => askPair(b), show: t.reading.started && !t.reading.finished ? () => openRecording(b) : null }[line.act]
  return [
    how?.is === 'same' && h('p', { class: 'small' }, PAIR_TEXT.same),
    w && h('p', { class: 'pside' }, h('b', {}, w.strong), ' ', link(w.go, w.label, w.go === 'read' ? () => readHeard(b, heardNow(b).T) : () => listenFrom(b, listenAt(p, t.reading.c)?.T)), ' ' + w.text),
    h('p', { class: 'pside ' + line.tone }, line.strong && h('b', {}, line.strong), line.strong && ' ', line.text, act && ' ', act && link(line.act, { check: 'check', answer: 'answer', together: PAIR_TEXT.together, show: PAIR_TEXT.show }[line.act], act))
  ].filter(Boolean)
}
const pairButton = (label, run, { go = false, link = false, k = null } = {}) => h('button', { type: 'button', class: link ? 'link' : go ? 'btn' : 'btn sec', data: { k }, onclick: run }, label)
function askPair (b) {
  const p = pairOf(b)
  const close = modal(h('h2', {}, PAIR_TEXT.ask), ...askKids({ p, info: pairInfo(b), button: pairButton, shut: () => close(), done: a => { pairs.now.answer(heardOf(b), b.texts[0].ref, a, p.hand); close(); refreshSection(true) } }))
  $('#modal input:checked')?.focus()
}
function checkPair (b) {
  const keep = (a, text) => pairs.now.answer(heardOf(b), b.texts[0].ref, a, text)
  const close = modal(h('h2', {}, PAIR_TEXT.check), ...checkKids({
    look: () => pairOf(b),
    hand: text => { keep(pairOf(b).answer || 1, text); refreshSection(true) },
    apart: () => { keep(0, pairOf(b).hand); close(); refreshSection(true) },
    forget: async ids => { const ok = await pairs.now.forget(heardOf(b), b.texts[0].ref, ids); refreshSection(true); return ok },
    button: pairButton,
    shut: () => close()
  }))
}
// A switch never leaves a place behind without a way back to it: the dock's "back to", the reader's "where you were".
function listenFrom (b, T) {
  if (T == null) return playBook(b)
  const was = heardNow(b)
  const here = inDock(b)
  if (here) savePlace() // the place that is left, to the second
  const v = heardOf(here ? bookAt(S.play.hash, S.play.idx)?.b ?? b : b)
  const { at, t } = placeAt(v.chapters, T)
  heardBack.switched(recordingKey(v), was, lastHeard(v.chapters))
  if (here) { wayBack.clear(); moveBook(at, t, { hold: false, quiet: true, switched: true }) } else playBookAt(v.chapters, at, t, { switched: true })
}
function readHeard (b, T) {
  const { ref } = b.texts[0]
  RD.arrive = { key: key(ref.h, ref.i), T }
  if (inDock(b)) pauseAudio()
  setFull(false)
  location.hash = href.read(ref.h, ref.i)
}
// **this is the place** in the dock: the second that plays belongs to the page that was last read.
const tieOf = b => {
  const t = b?.texts?.[0]; const r = t?.reading
  const p = r?.started && !r.finished && bookNow() != null ? pairOf(b) : null
  return mayShow(p) ? { p, c: Math.round(r.n > 0 ? Math.min(1, r.c / r.n) * p.n : r.c) } : null
}
// The dock keeps the book as it was when it was drawn; the page that was read last is newer.
const dockBook = () => (bookAt(S.play?.hash, S.play?.idx) || dk.book).b
// Only the full screen has it. What it rests on may come later than the dock, so it is looked at again while it plays.
function drawTie () {
  if (!dk?.tie || !dock.classList.contains('full')) return
  dk.tied = Date.now(); dk.tie.hidden = !tieOf(dockBook())
}
async function tiePlace () {
  const b = dockBook(); const tie = tieOf(b)
  if (!tie) return drawTie()
  const v = heardOf(b); const { ref } = b.texts[0]
  const kept = await pairs.now.show(v, ref, tie.p.n, tie.c, bookNow())
  if (!kept) return toast(PAIR_TEXT.unkept, 'bad')
  const fits = pairOf(b)?.places.used.some(x => x.id === kept.id)
  toast(fits ? PAIR_TEXT.kept : PAIR_TEXT.unfit, '', { label: 'undo', run: async () => { if (!await kept.undo()) toast(PAIR_TEXT.stuck, 'bad'); refreshSection(true) } })
  refreshSection(true)
}
// The recording in the full-screen dock, paused where it was left: there a chapter is chosen.
function openRecording (b, tries = 40) {
  if (!inDock(b) && tries === 40) { const { at, t } = resumePlace(b.chapters); playBookAt(b.chapters, at, t, { hold: true }) }
  if (inDock(b) && !dock.hidden && !RD.at.open()) setFull(true); else if (tries) setTimeout(() => openRecording(b, tries - 1), 250)
}
// Is it on its way, and why does it not sound? In the dock's words.
function soundTrouble (b) {
  const mine = k => b.chapters.some(c => key(c.ref.h, c.ref.i) === k)
  const coming = !!S.opening && mine(key(S.opening.hash, S.opening.idx))
  const r = coming || inDock(b) ? dockState(dockFacts()) : null
  const over = r?.phase === 'error' || (!coming && !!S.broke && mine(S.broke))
  return { coming, trouble: over ? { text: 'cannot play', over } : r?.warn ? { text: r.label, over } : null }
}
/** The recording of an open book, for the reader (readlisten.js); null where the library has none. */
function soundFor (hash, idx) {
  const k = key(hash, idx)
  const book = () => { const hit = localCat().byRef.get(k); return hit?.kind === 'book' && hit.item.forms.listen ? hit.item : null }
  const text = b => b.texts.find(t => t.ref.h === hash && t.ref.i === idx) ?? b.texts[0]
  const b = book()
  if (!b) return null
  const now = () => book() ?? b // it may be parted from its recording meanwhile
  const arrive = RD.arrive?.key === k ? RD.arrive.T : null
  return {
    arrive,
    info: pairInfo(b, text(b)),
    pair: (facts, lang) => {
      const p = pairOf(now(), { t: text(now()), facts, lang })
      // the book's own word on its language, which a look at the file (peekText) may not have brought yet: its page says the same then
      if (langCode(lang) && langCode(lang) !== text(now()).lang) lib.learn(hash, idx, { lang: langCode(lang) })
      return p
    },
    heard: () => heardNow(now()),
    time: async (facts, read) => {
      let x = timingOf(await RD.texts.read(TIMINGS.key(hash, idx)), facts)
      if (!x) { x = await read(); RD.timings.write(TIMINGS.key(hash, idx), x) }
      kept.timing.set(k, x)
    },
    answer: a => pairs.now.answer(heardOf(now()), { h: hash, i: idx }, a),
    show: (c, T, n) => pairs.now.show(heardOf(now()), { h: hash, i: idx }, n, c, T),
    hears: paused => inDock(now()) && (paused || dockOn()) ? bookNow() : null,
    play: T => { listenFrom(now(), T); leaveReader() },
    along: T => listenFrom(now(), T),
    sound: () => ({ on: inDock(now()), playing: dockOn(), T: bookNow(), total: dk?.book?.chapters.reduce((n, c) => n + (c.dur || 0), 0) ?? 0, rate: audio.playbackRate, rates: rateChoices(audio.playbackRate, BOOK_RATES), ...soundTrouble(now()) }),
    toggle: () => toggleDock(),
    skip: d => skipBook(d),
    setRate: r => setBookRate(r),
    open: () => { leaveReader(); openRecording(now()) }
  }
}
// A file of the book besides the one **read** opens: another format, or another edition.
function otherFile (t, first) {
  const w = otherWords(t, first, { here: !!refMark(t.ref.h, t.ref.i), f: bookFacts(t)?.f, mine: bookFacts(first)?.f })
  const k = 'text:' + key(t.ref.h, t.ref.i)
  return h('div', { class: 'row' },
    h('div', { class: 'ficon ext', 'aria-hidden': 'true' }, t.ext),
    h('div', { class: 'rmain' }, h('div', { class: 'rt' }, w.title), h('div', { class: 'rs' }, h('span', {}, w.small))),
    h('div', { class: 'ract' }, canRead(t)
      ? h('a', { class: 'link', href: href.read(t.ref.h, t.ref.i), data: { k } }, 'read this one')
      : !remoteOnly([t.ref]) && h('button', { class: 'link', type: 'button', data: { k }, onclick: () => saveFile(t.ref.h, t.ref.i) }, 'save a copy')))
}
// A book is finished in both its forms at once: it is one book.
// A form only a linked library has is not marked here, so it does not count either.
const finishHere = b => finishWork(b, { listen: b.chapters.some(x => acts(x.ref.h)), read: !!b.texts?.some(t => acts(t.ref.h)) })
// Only the forms that are not as the button says are touched: a place in a recording that is not finished stays. The undo
// puts back both, each as it was, but not what was heard or read since.
function finishBook (b) {
  const { done, listen, read } = finishHere(b)
  const texts = []
  for (const { ref } of read ? b.texts : []) {
    const t = readAt(ref.h, ref.i)
    if (done ? !t?.w?.[0] : ref !== b.texts[0].ref || t?.w?.[0]) continue // of several files the one it is read in
    texts.push({ b: ref.h, i: ref.i })
  }
  const heard = listen ? lib.marksOf(b.chapters.map(x => x.ref).filter(r => acts(r.h))) : []
  const mark = (on, list) => { for (const f of list) bookMarks.change(f, (d, seen) => setFinished(d, on, Date.now(), seen)); if (b.forms.read) RD.rev++ }
  mark(!done, texts)
  if (listen) setWatchedAll(b.chapters.map(x => x.ref), !done)
  const textNow = f => readAt(f.b, f.i)
  const left = { heard: lib.marksOf(heard), texts: new Map(texts.map(f => [f, structuredClone(textNow(f) ?? null)])) }
  const undo = () => {
    mark(done, texts.filter(f => sameMark(textNow(f), left.texts.get(f))))
    lib.putMarks(heard, left.heard)
    refreshSection(true)
  }
  toast(done ? 'Marked as unfinished' : 'Marked as finished', '', { label: 'undo', run: undo })
  refreshSection(true)
}

// What the reader worked out of a book while it was open (its length, its chapters), and what its file says of itself:
// both are kept in this browser, read when a page first asks, and drawn when they are there.
const kept = { facts: new Map(), details: new Map(), timing: new Map(), none: new Set(), timer: null } // none: books never opened here
function keptOf (map, k, read) {
  if (map.has(k)) return map.get(k)
  map.set(k, null)
  read().then(x => {
    if (!x) return
    map.set(k, x)
    clearTimeout(kept.timer)
    kept.timer = setTimeout(() => refreshSection(), 30)
  })
  return null
}
const bookFacts = t => { const k = key(t.ref.h, t.ref.i); return keptOf(kept.facts, k, async () => { const r = await RD.texts.read(k); if (!r) { if (!kept.none.has(k)) { kept.none.add(k); refreshSection() } return null } kept.none.delete(k); const { readText } = await import('./bookplace.js'); const x = readText(r, r.s?.length); return x && { n: x.n, f: x.f, toc: x.toc, s: x.s } }) }
// a book's own timing, read when it was open (reader.js); of an older file under the same name it says nothing
const timingHere = (t, facts) => { const x = facts && keptOf(kept.timing, key(t.ref.h, t.ref.i), async () => timingOf(await RD.texts.read(TIMINGS.key(t.ref.h, t.ref.i)), facts)); return x?.f === facts?.f ? x ?? null : null }
const detailsHere = t => keptOf(kept.details, key(t.ref.h, t.ref.i), async () => readDetails(await RD.texts.read(DETAILS.key(t.ref.h, t.ref.i))))

const openMarks = new Set() // files whose marks are all listed
// to a mark: the reader opens where it was left and goes there, so there is a way back
function readMark (k, c) { RD.mark = { k, c }; location.hash = href.read(...k.split(':').map((x, i) => i ? +x : x)) }
const noteDrafts = createDrafts([safeStorage(), safeSession()])
/** A book's marks as they read here: with the notes that wait for room. -> { rows, waits } */
function marksAt (file) { const t = bookMarks.read(file); return withDrafts(t?.m ?? [], noteDrafts.of(file, t?.c ?? 0)) }
/** markstore.js files(), with the notes that wait. */
const markedBooks = () => bookMarks.files().map(f => ({ ...f, m: withDrafts(f.m, noteDrafts.of(f, f.c)).rows }))
function markedFile (k, b) {
  const [hh, i] = k.split(':')
  const t = b.texts.find(t => key(t.ref.h, t.ref.i) === k)
  return { b: hh, i: +i, ti: t.title || b.title, au: b.author, m: marksAt({ b: hh, i: +i }).rows, facts: bookFacts(t) }
}
/** One file for each book, one after the other. files: { b, i, ti, au, facts? } */
async function saveMarks (asked) {
  const files = asked.map(f => ({ ...f, rows: marksAt(f).rows })) // at once: they may be cleared while the first is being saved
  const taken = new Set()
  try {
    const { readText } = await import('./bookplace.js')
    for (const f of files) {
      const r = f.facts ? null : await RD.texts.read(key(f.b, f.i))
      const text = marksText({ title: f.ti, author: f.au, rows: f.rows, facts: f.facts ?? (r && readText(r, r.s?.length)) })
      if (!await downloadBytes(new TextEncoder().encode(text), marksFileName(f.ti, taken))) return
    }
    if (saver) toast(files.length === 1 ? 'Saved.' : `${files.length} files saved.`)
  } catch (err) { toast(saver ? saveFailed(err) : 'Not saved. ' + (err.message || err), 'bad') }
}
const saveFirst = files => h('p', {}, h('button', { class: 'link', type: 'button', onclick: () => saveMarks(files) }, files.length === 1 ? CLEAR_TEXT.first : 'save them as text files first'))
/** files: with the marks (m) that were counted when it was asked: no others go. place: the place in the book stays. whole: as it was said. */
async function clearBooks (files, place, whole = false) {
  let left = 0; let stay = 0; let ask = false
  for (const f of files) {
    const only = f.m.map(r => r[0])
    const r = await clearMarks(bookMarks, f, { only, place, whole })
    if (r.ok) { noteDrafts.clear(f, only, bookMarks.read(f)?.c); stay += r.stay } else if (r.whole) ask = true; else left++
  }
  if (left) toast(CLEAR_TEXT.failed(left, files.length), 'bad'); else if (stay) toast(CLEAR_TEXT.stay(stay))
  refreshSection(true)
  if (ask) askClear(files) // it has come to that while it was asked
}
/** files: markstore.js files(), or markedFile(). gone: their torrents are not here any more, so nothing of them is kept. */
function askClear (files, { gone = false, then = () => {} } = {}) {
  const whole = !gone && goesWhole(bookMarks, files[0], files[0].m.map(r => r[0]))
  confirmBox(CLEAR_TEXT.title, [
    h('p', {}, gone ? CLEAR_TEXT.asksAll(files) : CLEAR_TEXT.asks(files[0].m, files[0].ti)),
    h('p', {}, gone ? CLEAR_TEXT.everywhere + ' ' + CLEAR_TEXT.placeToo : CLEAR_TEXT.goes(whole)),
    saveFirst(files)
  ], [{ label: CLEAR_TEXT.clear, danger: true, padNo: true, run: () => clearBooks(gone ? leftOf(files, markedBooks(), hh => lib.has(hh)) : files, !gone, whole).then(then) }])
}
const openChapters = new Set() // books whose chapter list is open: a redraw keeps it so

// Another recording or format of the same book: playing it makes it the one the page resumes.
// A book the indexer was unsure of: why, and the two ways to settle it. next: the row focus moves to
// once this one is gone (its own controls go with it).
function lookRow (b, next) {
  const done = () => {
    refreshSection(true)
    const to = next && view.querySelector(`[data-k="${CSS.escape('look-edit:' + next.id)}"]`)
    ;(to || $('#look-h'))?.focus({ preventScroll: true })
  }
  return h('div', { class: 'row' },
    b.forms.listen ? h('div', { class: 'ficon audio' }, icon('audio')) : h('div', { class: 'ficon ext', 'aria-hidden': 'true' }, b.texts[0].ext),
    h('div', { class: 'rmain' },
      h('a', { class: 'rt', href: href.book(b.id) }, b.title),
      h('div', { class: 'rs' }, h('span', {}, b.author), ...unsureWords(b).map(w => h('span', {}, w)))),
    h('div', { class: 'ract' },
      h('button', { class: 'btn sec sm', type: 'button', data: { k: 'look-edit:' + b.id }, 'aria-label': 'edit ' + b.title, onclick: () => editItem('book', b, done) }, 'edit'),
      h('button', { class: 'btn sec sm', type: 'button', data: { k: 'look-ok:' + b.id }, 'aria-label': b.title + ' is fine as is', onclick: () => { lib.setOverrides(b.refs, { type: b.forms.listen ? 'chapter' : 'ebook' }); toast('Kept as it is'); done() } }, 'fine as is')))
}

// A book to read that may be the same as a recording of nearly the same name: nothing is joined before its user says so.
function pairRow ({ text, heard }, next) {
  const done = () => {
    refreshSection(true)
    const to = next && view.querySelector(`[data-k="${CSS.escape('pair-one:' + next.id)}"]`)
    ;(to || $('#look-h'))?.focus({ preventScroll: true })
  }
  return h('div', { class: 'row' },
    h('div', { class: 'ficon ext', 'aria-hidden': 'true' }, text.texts[0].ext),
    h('div', { class: 'rmain' },
      h('a', { class: 'rt', href: href.book(text.id) }, text.title),
      h('div', { class: 'rs' }, h('span', {}, pairWords(heard)))),
    h('div', { class: 'ract' },
      h('button', { class: 'btn sec sm', type: 'button', data: { k: 'pair-one:' + text.id }, onclick: () => { joinBooks(text, heard); done() } }, BOOK_TEXT.one),
      h('button', { class: 'btn sec sm', type: 'button', data: { k: 'pair-apart:' + text.id }, onclick: () => { partBooks(text); done() } }, BOOK_TEXT.apart)))
}
// Both are written at the file to read alone; what stands at the recording is never touched.
function joinBooks (text, heard) {
  lib.joinText(text.textRefs, { title: heard.title, author: heard.ownFields.author })
  toast(BOOK_TEXT.oneNow)
}
// Parted from a recording the file has its own name again; one that stood alone keeps what was said of it.
function partBooks (b) {
  lib.partText(b.textRefs)
  toast(BOOK_TEXT.apartNow)
}

function recordingRow (v) {
  const r = v.parts[0]
  const corner = rowCorner(v, 'r:' + key(r.h, r.i), recordingLine(v))
  return withCorner(h('div', { class: 'row' },
    h('div', { class: 'ficon audio' }, icon('audio')),
    h('div', { class: 'rmain' },
      h('button', { class: 'rt', type: 'button', data: { k: 'r:' + key(r.h, r.i) }, onclick: () => { const { at, t } = resumePlace(v.chapters); playBookAt(v.chapters, at, t) } }, recordingLine(v)),
      h('div', { class: 'rs' }, h('span', {}, fmtBytes(v.size)), h('span', {}, nameOf(r.h)), !acts(r.h) && h('span', {}, badgeFor({ refs: v.parts })), diskWord(corner.refs(), true), srcOf([r.h])))), corner)
}

// Music or audiobook, and whose: said once for every file of the album or book. A corrected author goes to
// the other books of the same torrent that had the same wrong one (books.js sameAuthorBooks).
// stay: keep this screen (the needs-a-look list) and call then() once saved, instead of going to the book's page.
function identifyAudio (refs, cur, book = null, { stay = false, then = null } = {}) {
  const own = refs.some(r => lib.get(r.h)?.ov?.[r.i]?.type) // a source choice alone is no edit
  const field = (label, name, value, attrs = {}) => h('label', { class: 'field' }, h('span', {}, label), h('input', { name, value: value ?? '', autocomplete: 'off', ...attrs }))
  // nothing of it is heard: it stays a book, without who reads it aloud
  const toRead = cur.type === 'ebook'
  const type = h('select', { name: 'type' }, (toRead ? [['ebook', 'book']] : [['track', 'music'], ['chapter', 'audiobook']]).map(([v, t]) => h('option', { value: v, selected: v === cur.type }, t)))
  const box = h('div', { class: 'fields' },
    field('title', 'title', cur.title), field('author', 'author', cur.author), !toRead && field('read by', 'narrator', cur.narrator),
    field('series', 'series', cur.series), field('number', 'seriesIndex', cur.seriesIndex, { inputmode: 'decimal' }), field('year', 'year', cur.year, { inputmode: 'numeric' }))
  // a corrected author may be wrong on the torrent's other books too: offered, ticked, never forced
  const ownAuthor = r => Object.hasOwn(lib.get(r.h)?.ov?.[r.i] || {}, 'author')
  const pool = book ? sameAuthorBooks(localCat().books, book, { own: ownAuthor }).length : 0
  const spread = pool > 0 && h('input', { type: 'checkbox', name: 'spread', checked: true })
  const spreadRow = spread && h('label', { class: 'opt' }, spread,
    `if the author changes, also set it on ${pool === 1 ? 'the other book' : 'the ' + pool + ' other books'} from this torrent that had the same one`)
  if (spreadRow) box.append(spreadRow)
  // music: the album's artist, name and year for every track (no artist or loose singles are fixed here)
  const trackBox = h('div', { class: 'fields' },
    field('artist', 'tArtist', cur.artist), field('album', 'tAlbum', cur.album), field('year', 'tYear', cur.type === 'track' ? cur.year : '', { inputmode: 'numeric' }))
  const sync = () => { box.hidden = type.value !== 'chapter' && !toRead; trackBox.hidden = type.value !== 'track' }
  type.addEventListener('change', sync)
  const num = v => v.trim() === '' || isNaN(+v) ? '' : +v
  const apply = ov => {
    const others = book && spread?.checked && (ov?.type === 'chapter' || ov?.type === 'ebook')
      ? sameAuthorBooks(localCat().books, book, { author: ov.author, own: ownAuthor })
      : []
    lib.setOverrides(refs, ov)
    if (others.length) lib.mergeOverrides(others.flatMap(x => x.refs), { type: 'chapter', author: ov.author })
    close()
    toast(!ov ? 'Reset' : others.length ? `Saved. The author is also set on ${others.length === 1 ? 'one other book' : others.length + ' other books'} from the same torrent.` : 'Saved')
    if (stay) { then?.(); return }
    // its page may be gone: the album is a book now, or the title in the address changed
    const now = cat().byRef.get(key(refs[0].h, refs[0].i))
    const to = now?.kind === 'book' ? href.book(now.item.id) : now?.kind === 'album' ? href.album(now.item.artistId, now.item.id) : null
    if (to && to !== location.hash) location.replace(to)
  }
  const form = h('form', {
    onsubmit: ev => {
      ev.preventDefault()
      const d = Object.fromEntries(new FormData(ev.target))
      apply(d.type === 'chapter' || toRead
        ? { type: toRead ? 'ebook' : d.type, title: d.title.trim(), author: d.author.trim(), ...(!toRead && { narrator: d.narrator.trim() }), series: d.series.trim(), seriesIndex: num(d.seriesIndex), year: num(d.year) }
        : trackOverride({ artist: d.tArtist, album: d.tAlbum, year: d.tYear }))
    }
  },
  !toRead && h('label', { class: 'field' }, h('span', {}, 'type'), type), trackBox, box,
  h('div', { class: 'foot' },
    h('span', {}, own ? 'Set by hand.' : toRead ? 'Read from the file and its name.' : 'Read from names and tags.'),
    h('div', { class: 'ract' },
      // a book to read with a recording: they may be parted here too (reset joins them again)
      book?.texts && book.forms.listen && !stay && book.textRefs.every(r => acts(r.h)) && h('button', { class: 'btn sec sm', type: 'button', onclick: () => { partBooks(book); close(); refreshSection(true) } }, BOOK_TEXT.apart),
      own && h('button', { class: 'btn sec sm', type: 'button', onclick: () => apply(null) }, 'reset'),
      h('button', { class: 'btn sm', type: 'submit' }, 'save'))))
  sync()
  const close = modal(h('h3', {}, 'identify'), form)
}

/* ---- identify (manual match) ---- */

const ID_TYPES = ['movie', 'episode', 'extra', 'other']
// parts: a film's other parts, which a new title or year must follow so the film stays one
function identify (ref, parts = null, then = null) {
  const e = lib.get(ref.h); const f = e?.files?.[ref.i]
  if (!f) return
  const m = f.m; const ov = e.ov?.[ref.i] || {}
  const field = (label, name, value, attrs = {}) => h('label', { class: 'field' }, h('span', {}, label), h('input', { name, value: value ?? '', autocomplete: 'off', ...attrs }))
  const type = h('select', { name: 'type' }, ID_TYPES.map(t => h('option', { value: t, selected: t === m.type }, t)))
  const movieBox = h('div', { class: 'fields' },
    field('title', 'title', m.type === 'movie' ? m.title : ''), field('year', 'year', m.type === 'movie' ? m.year : '', { inputmode: 'numeric' }), field('edition', 'edition', m.edition))
  const epBox = h('div', { class: 'fields' },
    field('show', 'show', m.show), field('season', 'season', m.season, { inputmode: 'numeric' }), field('episode', 'episode', m.episode, { inputmode: 'numeric' }))
  const sync = () => { movieBox.hidden = type.value !== 'movie'; epBox.hidden = type.value !== 'episode' }
  type.addEventListener('change', sync)
  const num = v => v === '' || v == null || isNaN(+v) ? undefined : +v
  const form = h('form', {
    onsubmit: ev => {
      ev.preventDefault()
      const d = Object.fromEntries(new FormData(ev.target))
      const ov = d.type === 'movie'
        ? { type: d.type, title: d.title.trim(), year: num(d.year), edition: d.edition.trim() }
        : d.type === 'episode' ? { type: d.type, show: d.show.trim(), season: num(d.season), episode: num(d.episode) } : { type: d.type }
      if (d.type === 'movie' && parts?.length > 1) lib.setOverrides(parts, ov); else lib.setOverride(ref.h, ref.i, ov)
      close()
      toast('Saved')
      then?.()
    }
  },
  h('label', { class: 'field' }, h('span', {}, 'type'), type), movieBox, epBox,
  h('div', { class: 'foot' },
    h('span', {}, ov.type ? 'Set by hand.' : 'Read from the file name.'),
    h('div', { class: 'ract' },
      // a film saved over all its parts is reset over all of them, or the parts left renamed split it
      ov.type && h('button', { class: 'btn sec sm', type: 'button', onclick: () => { if (parts?.length > 1) lib.setOverrides(parts, null); else lib.setOverride(ref.h, ref.i, null); close(); toast('Reset') } }, 'reset'),
      h('button', { class: 'btn sm', type: 'submit' }, 'save'))))
  sync()
  const close = modal(h('h3', {}, 'identify'), h('p', { class: 'mono path' }, f.p), form)
}

/* ------------------------------------------------------------- torrent view */

function showTorrent (hash, idx) {
  if (refusedNew(hash)) return location.replace('#/')
  renderTabs({ view: 'torrent' })
  const same = V.hash === hash && S.cur === hash
  S.cur = hash
  gc()
  adoptRemote(hash) // with its name, trackers and file list, not as a bare hash
  if (!lib.has(hash)) lib.upsert(hash, {})
  lib.touch(hash)
  if (!same) renderTorrent()
  if (lib.get(hash)?.partial) lib.loadDetail(hash).then(e => { if (S.cur === hash && !e?.partial) renderTorrent() })
  // arriving here is a press; a redraw of the same address is not
  const by = PT.arrived; PT.arrived = false
  const again = idx != null ? () => { location.hash = href.torrent(hash, idx) } : route
  if (by) PT.early = gateHere() && !gateHere().brief ? null : { hash, again, at: Date.now() }
  if (meetsChoice(again, by, idx != null ? href.torrent(hash) : pageHash())) {
    if (idx != null) putPage(href.torrent(hash)) // a second press asks again
    S.from = S.fromKey = null
    if (S.video) closeTheater(false)
    return
  }
  if (beingProved(gateHere())) PT.refused = hash
  connect(hash).then(t => { if (S.cur === hash) { renderTorrent(); if (t.ready) { maybeAutoplay(t); peekTorrent(t) } } }).catch(err => { if (!err.held) toast(gateClosed()?.text ?? 'Could not start torrent: ' + (err.message || err), 'bad') }) // held: the head says it (drawGateNote)
  if (idx != null) openFile(hash, idx)
  else { S.from = S.fromKey = null; if (S.video) closeTheater(false) }
}

function treeOf (files) {
  const root = { dirs: new Map(), files: [] }
  files.forEach((f, i) => {
    const parts = f.p.split('/'); parts.pop()
    let n = root
    for (const d of parts) { if (!n.dirs.has(d)) n.dirs.set(d, { dirs: new Map(), files: [] }); n = n.dirs.get(d) }
    n.files.push({ f, i })
  })
  let top = root; let name = ''
  while (!top.files.length && top.dirs.size === 1) { [name, top] = [...top.dirs][0] }
  return { top, name }
}

function renderTorrent () {
  const hash = S.cur; if (!hash) return
  const e = lib.get(hash) || { h: hash }
  const t = S.live.get(hash)
  const focused = document.activeElement?.closest?.('.row[data-idx]')
  // the rows on screen are V.hash's, which is another torrent's while the view is switching
  if (focused && view.contains(focused) && V.hash === hash) wantRowFocus = { hash, idx: +focused.dataset.idx }
  const diskAt = V.hash === hash ? linkAt(V.disk) : -1
  V.hash = hash; V.rows.clear()
  const k = e.cls?.kind || 'other'
  const name = e.n || t?.name || 'Waiting for metadata'
  document.title = (e.n || 'Torrent') + ' · Mote'

  V.dot = h('span', { class: 'dot', 'aria-hidden': 'true' }); V.status = h('span', {}, LABEL.starting)
  V.peers = h('b', {}, '0'); V.down = h('b', {}, '0 B/s'); V.up = h('b', {}, '0 B/s'); V.cache = h('b', {}, '0 B')
  V.notice = h('div', { class: 'notice', hidden: true })
  V.disk = h('div', { class: 'diskbar' }); V.diskKey = null
  const arrow = (glyph, word) => [h('span', { 'aria-hidden': 'true' }, glyph + ' '), h('span', { class: 'sr' }, word + ' ')]
  const stats = h('div', { class: 'stats' },
    h('span', {}, V.dot, V.status), h('span', {}, 'peers ', V.peers), h('span', {}, arrow('↓', 'down'), V.down), h('span', {}, arrow('↑', 'up'), V.up), h('span', {}, 'cached ', V.cache))

  const mediaCount = (e.files || []).filter(f => f.m.kind === 'video' || f.m.kind === 'audio').length
  const actions = h('div', { class: 'actions' },
    // a remote starts on play; share, save all and remove are for the person at this screen (data-pad skip)
    mediaCount > 0 && h('button', { class: 'btn', type: 'button', data: { padStart: '' }, onclick: () => { const i = defaultRef(lib.get(hash)); if (i != null) playFromList(hash, i, e.files[i].m.kind) } }, [icon('play'), 'play']),
    h('button', { class: 'btn sec', type: 'button', data: { pad: 'skip' }, onclick: () => openShare(hash, null) }, [icon('share'), 'share']),
    e.files && 'showDirectoryPicker' in window && h('button', { class: 'btn sec', type: 'button', data: { pad: 'skip' }, onclick: () => saveAll(hash) }, [icon('download'), 'save all']),
    h('button', { class: 'btn sec', type: 'button', data: { pad: 'skip' }, title: engine.mode === 'bridge' ? 'Remove from the library; the bridge deletes its cached data' : 'Remove from the library', onclick: () => removeTorrent(hash, () => { location.hash = href.list('files'); toast('Removed') }) }, [icon('trash'), 'remove']),
    ...pluginActions(hash))

  const head = h('div', { class: 'thead' },
    h('h1', { class: 'display' }, name),
    h('div', { class: 'sub' }, e.files && h('span', {}, KIND_LABEL[k]), e.cls?.detail && h('span', {}, e.cls.detail), e.size && h('span', {}, fmtBytes(e.size)), h('span', { class: 'mono', title: e.h }, e.h.slice(0, 12)), srcOf([e.h || hash])),
    healthLine(e.h, { local: e.files ? defaultRef(e) != null && !!refMark(e.h, defaultRef(e)) : false }),
    whyNotLine(e.h),
    actions)

  // metadata a source supplied when this item was added from it (SOURCES.md): shown with where it came from
  // only the adding plugin's record, its links checked against that plugin's hosts as they are now
  const sup = e.pa ? suppliedOf(e.pa, { by: e.by, allowed: hh => hostAllowed(hh, PL.host?.get(e.by)?.rec.granted.hosts || []) }) : null
  const about = sup && h('section', { class: 'dsec psupplied', 'aria-label': 'about this item' },
    h('h2', {}, 'about ', h('span', { class: 'n' }, 'from ' + pluginName(sup.pid))),
    sup.md.title && h('p', {}, h('b', {}, sup.md.title)),
    sup.md.summary && h('p', { class: 'summary' }, sup.md.summary),
    h('dl', { class: 'pfacts' }, suppliedLines(sup.md).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, k === 'page' ? h('a', { class: 'link', href: v, target: '_blank', rel: 'noopener noreferrer' }, v) : v)])))
  const filesBox = h('div', { class: 'files' })
  if (e.files) {
    const { top, name: root } = treeOf(e.files)
    const many = e.files.length > 80
    const build = (node, label, open) => {
      const body = [
        ...[...node.dirs].sort((a, b) => natural(a[0], b[0])).map(([n, d]) => build(d, n, !many)),
        ...node.files.sort((a, b) => cmpFiles(a.f, b.f)).map(x => fileRow(hash, x.i, x.f))
      ]
      if (label == null) return h('div', { class: 'tree' }, body)
      return h('details', { open }, h('summary', {}, icon('folder'), ' ', label), h('div', { class: 'tree' }, body))
    }
    if (e.partial) filesBox.append(h('p', { class: 'quietline' }, `Media files only: the other ${plural(e.files.length - e.files.filter(Boolean).length, 'file')} are listed once the torrent's metadata arrives.`))
    if (root) filesBox.append(h('div', { class: 'rootdir' }, icon('folder'), ' ', root))
    filesBox.append(build(top, null))
  } else {
    filesBox.append(h('p', { class: 'empty' }, h('span', { class: 'dot wait', 'aria-hidden': 'true' }), LABEL.meta))
  }
  // arriving by a share link or a torrent route without the bridge: say so, never block
  const banner = noticeFor('torrent') === 'looking' ? noBridge() : ['banner', 'required'].includes(noticeFor('torrent')) &&
    h('p', { class: 'notice bridgebar' }, NOTICE_TEXT.banner + ' ', setupLink())
  V.banner = !!banner
  view.replaceChildren(...[
    banner, S.shelf?.hash === hash ? h('a', { class: 'back', href: S.shelf.from }, icon('back'), ' ' + S.shelf.label) : h('a', { class: 'back', href: href.list('files') }, icon('back'), ' files'), head, stats, V.notice, V.disk, about, filesBox].filter(Boolean),
    h('footer', { class: 'fine' }, storageNote({ bridge: engine.mode === 'bridge', cache: C.state?.cache })))
  renderDiskBar()
  focusLink(V.disk, diskAt)
  const refocus = rowToRefocus(wantRowFocus, hash)
  if (refocus != null && theater.hidden && $('#modal').hidden && (document.activeElement === document.body || document.activeElement === view)) focusRow(refocus)
  updateLive()
}

function chip (x) { return x ? h('span', { class: 'chip' }, x) : null }
// 'kept' / 'cached' after a row's details, in words (not colour alone)
function diskChip (hash, idx) { const m = refMark(hash, idx); return m ? h('span', { class: 'cs ' + m }, MARK_LABEL[m]) : null }
// In the file view audio plays in the dock right here; everything else opens the theater.
function playFromList (hash, idx, kind) {
  started(hash, idx)
  if (kind === 'audio') openFile(hash, idx)
  else location.hash = href.torrent(hash, idx)
}

function fileRow (hash, idx, f) {
  const m = f.m
  const playable = m.kind === 'video' || m.kind === 'audio' || m.kind === 'image' || m.kind === 'ebook' || (m.kind === 'text' && f.l < 1 << 20)
  const name = f.p.split('/').pop()
  const title = (m.kind === 'video' || m.kind === 'audio') ? m.label : name
  const subs = []
  if (m.kind === 'video') subs.push(chip(m.sample ? 'sample' : m.extra ? EXTRA_LABEL[m.extra] : m.type), chip(m.resolution), chip(m.source), chip(m.vcodec), chip(m.hdr), m.dur && h('span', {}, fmtTime(m.dur)))
  if (m.kind === 'audio') subs.push(chip(m.type), playingLine(m) && h('span', {}, playingLine(m)), m.year && h('span', {}, m.year), m.dur && h('span', {}, fmtTime(m.dur)))
  const bar = h('i')
  const play = () => playFromList(hash, idx, m.kind)
  const media = m.kind === 'video' || m.kind === 'audio'
  let main
  if (!playable) main = h('div', { class: 'rt', title: f.p }, title)
  else if (m.kind === 'ebook') main = h('a', { class: 'rt', title: f.p, href: href.read(hash, idx) }, title)
  else if (m.kind === 'audio') main = h('button', { class: 'rt', type: 'button', title: f.p, onclick: play }, title)
  else main = h('a', { class: 'rt', title: f.p, href: href.torrent(hash, idx) }, title)
  const read = m.kind === 'ebook' || readsInRow(f) ? h('span', { class: 'rread', data: { book: key(hash, idx) } }, readSaid(hash, idx)) : null
  const rc = h('div', { class: 'rc', hidden: true })
  const row = h('div', { class: 'row', data: { idx } },
    h('div', { class: 'ficon ' + m.kind, ...artProps(f.th) }, !f.th && icon(m.kind in { video: 1, audio: 1, image: 1, text: 1 } ? m.kind : 'file')),
    h('div', { class: 'rmain' }, main,
      h('div', { class: 'rs' }, title !== name && h('span', {}, name), h('span', {}, fmtBytes(f.l)), subs, read), rc),
    h('div', { class: 'ract' },
      readsInRow(f) && h('a', { class: 'btn sec sm', href: href.read(hash, idx), 'aria-label': 'Read ' + title }, 'read'),
      mayFile(f) && h('button', { class: 'btn sec sm', type: 'button', 'aria-label': 'Add ' + title + ' to books', data: { k: 'to-books' }, onclick: () => { lib.setOverride(hash, idx, { type: 'ebook' }); updateRow(hash, idx); toast('Added to books') } }, 'add to books'),
      playable && m.kind !== 'ebook' && ib(media ? 'play' : 'image', (media ? 'Play ' : 'Preview ') + title, play, { cls: 'go', tip: media ? 'Play' : 'Preview' }),
      ib('link', 'Share link to ' + name, () => openShare(hash, idx), { tip: 'Share link' }),
      ib('download', 'Download ' + name, () => saveFile(hash, idx), { tip: 'Download' })),
    h('div', { class: 'bar' }, bar))
  V.rows.set(idx, { row, bar, rc, name, media })
  if (S.play?.hash === hash && S.play.idx === idx) row.classList.add('now')
  return row
}

function updateRow (hash, idx) {
  if (S.cur !== hash || V.hash !== hash) return
  const old = V.rows.get(idx); const e = lib.get(hash)
  if (!old || !e?.files?.[idx]) return
  const fresh = fileRow(hash, idx, e.files[idx])
  old.row.replaceWith(fresh)
  updateLive()
}

function updateLive () {
  pollMotes()
  const hash = S.cur
  if (hash && V.hash === hash && V.status) {
    const t = S.live.get(hash)
    const sum = engine.mode === 'bridge' && cacheTorrent(hash) ? torrentSummary(cacheTorrent(hash), liveOf(hash)) : null
    // once a tick, for the stats, the line and every file row
    const lv = liveOf(hash)
    const pf = peersFor(hash, t ? t.numPeers || 0 : lv?.peers || 0)
    const live = lv && { ...lv, ...pf }
    if (t) {
      V.peers.textContent = pf.peers
      V.down.textContent = fmtSpeed(t.downloadSpeed)
      V.up.textContent = fmtSpeed(t.uploadSpeed)
      V.cache.textContent = fmtBytes(sum ? sum.cached + sum.kept : t.downloaded)
    }
    // the same words as the player's loader (stages.js), so the two never disagree
    const g = gateHere()
    const asks = netOf(hash) ? null : choiceWaits(g) || (comingNow(g) ? { text: checkingWords(g), choose: false } : null)
    const line = netOf(hash) ? { text: heldNet(hash) ? NET_TEXT.held : NET_TEXT.state, tone: 'off' } : asks ? { text: 'waiting', tone: 'off' } : torrentLine({
      torrent: !!t,
      connecting: S.connecting.has(hash),
      metadata: !!t?.ready,
      ...pf,
      received: t?.ready && t.files?.some(f => f.progress > 0) ? 1 : (t?.downloaded || 0),
      waited: t ? (Date.now() - (t.__t0 || Date.now())) / 1000 : 0,
      mode: engine.mode === 'bridge' ? 'bridge' : 'webrtc',
      state: liveOf(hash)?.state || cacheTorrent(hash)?.state || null,
      closed: gateClosed(),
      offline: !navigator.onLine
    })
    V.dot.className = 'dot ' + (line.tone === 'off' ? '' : line.tone)
    // the stats row is lowercase: the device's name stays as written
    if (V.status.textContent !== line.text) {
      const at = pf.mote ? line.text.indexOf(pf.mote) : -1
      V.status.replaceChildren(...(at < 0 ? [line.text] : [line.text.slice(0, at), h('span', { class: 'asis' }, pf.mote), line.text.slice(at + pf.mote.length)]))
    }
    V.notice.hidden = !line.notice && !asks
    if (asks) paintWaiting(asks, hash)
    if (line.notice && V.notice.dataset.text !== line.notice.text) {
      V.notice.dataset.text = line.notice.text
      V.notice.replaceChildren(line.notice.text + ' ', (line.notice.hint === 'bridge' && setupLink()) || '')
    }
    renderDiskBar()
    for (const [idx, r] of V.rows) {
      const { row, bar } = r
      const d = S.dl.get(key(hash, idx))
      const f = t?.ready ? t.files[idx] : null
      const fs = sum?.files[idx]
      const p = d ? d.written / (d.total || 1) : fs ? fs.fraction : (f ? f.progress : 0)
      updateRowDisk(hash, idx, r, fs, live)
      bar.style.width = (p * 100).toFixed(1) + '%'
      bar.parentNode.style.opacity = (!d && p >= 1 && f && f.length < 1e6) ? 0 : 1
      row.classList.toggle('now', S.play?.hash === hash && S.play.idx === idx)
    }
  }
}
setInterval(updateLive, 1000)

// A pressed link goes with the state it belonged to: the keyboard goes on from the one in its place.
const linksIn = box => box ? [...box.querySelectorAll('.link')] : []
const linkAt = box => linksIn(box).indexOf(document.activeElement)
function focusLink (box, at) { if (at >= 0) linksIn(box).at(Math.min(at, linksIn(box).length - 1))?.focus({ preventScroll: true }) }

// The torrent's line of cache state and whole-torrent actions, under the stats. Without the bridge
// it says once that warming and keeping need it (unless the bridge banner above already says so).
function renderDiskBar () {
  const hash = S.cur; const box = V.disk
  if (!box || V.hash !== hash || !document.contains(box)) return
  const c = controls()
  const t = c === 'controls' ? cacheTorrent(hash) : null
  const sum = t ? torrentSummary(t, liveOf(hash)) : null
  const acts = sum ? torrentActions(sum) : []
  if (!t && netOf(hash)) return box.replaceChildren() // nothing to warm or keep
  if (c === 'controls' && !t?.files?.length) return unknownDiskBar(hash, box)
  const k = c + '|' + (t ? 't' : '') + '|' + acts.map(a => a.id).join() + '|' + V.banner
  if (k !== V.diskKey) {
    V.diskKey = k
    const at = linkAt(box)
    V.dsum = h('span', { class: 'dsum' })
    box.classList.remove('diskline')
    if (c === 'bridge') box.replaceChildren(...(V.banner ? [] : [noBridge(CONTROLS_TEXT.bridge)]))
    else if (c === 'off') box.replaceChildren(h('p', { class: 'quietline' }, CONTROLS_TEXT.off))
    else if (!t) box.replaceChildren()
    else {
      box.replaceChildren(h('span', { class: 'dlabel' }, 'on disk'), V.dsum,
        ...acts.map(a => h('button', { class: 'link', type: 'button', title: a.tip, onclick: () => a.id === 'drop' ? dropCached(hash) : a.only ? setModes(hash, a.only, a.mode) : setMode(hash, null, a.mode) }, a.label)),
        h('a', { class: 'link', href: href.disk() }, 'all cached and kept'))
    }
    focusLink(box, at)
  }
  if (sum) setText(V.dsum, sum.text)
}

// A torrent whose files the bridge does not know yet: warm and keep mean all of it, once it has the file details.
function unknownDiskBar (hash, box) {
  if (V.diskKey !== 'unknown') { V.diskKey = 'unknown'; V.dline = { el: box, key: '' }; box.classList.add('diskline') }
  const e = lib.get(hash)
  const refs = torrentRefs(e, null) || wholeRef(hash, e?.size, DISK.pending)
  const w = lineWords(diskSet(refs))
  for (const a of w.links) if (a.id === 'warm' || a.id === 'keep') a.label += ' all'
  fillDiskLine(V.dline, w, a => pressDisk(a, hash, lib.get(hash)?.n || 'the torrent'))
}

// One file's cache line: state in words, how far, and what can be done. Rebuilt only when the state
// changes, so a focused button is not replaced under the keyboard.
function updateRowDisk (hash, idx, r, fs, live) {
  // in a torrent of many small files, untouched non-media files stay one line each
  const show = controls() === 'controls' && !!fs && (fs.state !== 'none' || r.media || V.rows.size <= 40)
  r.rc.hidden = !show
  r.row.dataset.disk = show ? fs.state : ''
  if (!show) return
  const w = fileWords(fs, live)
  const k = rowKey(fs)
  if (r.rcKey !== k) {
    r.rcKey = k
    r.rcDetail = h('span', { class: 'cd' })
    r.rc.replaceChildren(...[h('span', { class: 'cs ' + fs.state }, w.label), r.rcDetail,
      fs.state === 'kept' && fs.localPath && pathText(fs.localPath),
      ...fileActions(fs).map(a => h('button', {
        class: 'link' + (a.id === 'deleteKept' ? ' danger' : ''),
        type: 'button',
        title: a.tip,
        'aria-label': a.label + ': ' + r.name,
        onclick: () => a.id === 'deleteKept' ? deleteKept(hash, idx) : a.id === 'resume' ? holdAction('resume', hash, idx) : setMode(hash, idx, a.mode)
      }, a.label))].filter(Boolean))
  }
  setText(r.rcDetail, w.detail)
}

/* ----------------------------------------------------------------- playback */

/** The user pressed play for this file: it may be read from now on. What nobody pressed for calls openFile. */
function playFile (hash, idx, order) { started(hash, idx); return openFile(hash, idx, order) }
// order: the order a song was reached in (playorder.js); without one, the song was pressed and brings its album.
async function openFile (hash, idx, order) {
  adoptRemote(hash)
  // a book's address as a file (a link made by hand, a plugin's row): it is read, not played
  if (lib.get(hash)?.files?.[idx]?.m.kind === 'ebook') {
    if (S.cur === hash && /\/\d+$/.test(location.hash)) putPage(href.torrent(hash))
    location.hash = href.read(hash, idx)
    return
  }
  // an address, a countdown: nobody pressed for this file, and reading it would ask somebody for it
  const why = notFetched(hash) || (chosenNet(hash, idx) ? null : NET_TEXT.press)
  if (why) { // nothing is opened, and what plays goes on
    for (const at of [S.hold, S.rate, S.exact, S.start]) at.delete(key(hash, idx))
    S.going = null; S.broke = key(hash, idx)
    toast(why)
    if (S.cur !== hash || !/\/\d+$/.test(location.hash)) return
    // the address asked for it: a film from before goes, and a second press says it again
    if (theater.hidden) return putPage(href.torrent(hash))
    return closeTheater(true)
  }
  if (meetsChoice(() => openFile(hash, idx, order))) return
  S.broke = null
  const e = lib.get(hash)
  const known = e?.files?.[idx]
  if (known?.m.kind === 'video' || known?.m.kind === 'image' || known?.m.kind === 'text') openTheater(hash, idx)
  // a start time asked for this play (a plugin's, a link's) belongs to this attempt only
  const forgetStart = () => { S.going = null; S.hold.delete(key(hash, idx)); S.rate.delete(key(hash, idx)); S.exact.delete(key(hash, idx)); S.start.delete(key(hash, idx)) }
  // a song of an order may be of a file list not read yet (a linked Mote's, cut short)
  const opening = known?.m.kind === 'audio' || (order && !known) ? startOpening(hash, idx, order) : null
  // a later play, or stop, while this one connects: this one gives way
  const gone = () => !!opening && S.opening !== opening
  const endOpening = () => {
    if (!opening || S.opening !== opening) return
    DO.failed(S)
    dropNext()
    renderDock()
    gc(true)
  }
  // what this attempt asked for goes with it, unless the attempt that replaced it is for the same file
  const abandon = () => {
    gc(true)
    const k = key(hash, idx)
    if (S.opening && key(S.opening.hash, S.opening.idx) === k) return
    if (S.going === k) S.going = null
    S.hold.delete(k); S.rate.delete(k); S.exact.delete(k); S.start.delete(k)
  }
  // the theater this attempt opened: a newer one (another file, or this one opened again because its
  // torrent stopped getting events: reopenTheater) is not this attempt's to close
  const shown = tv && tv.hash === hash && tv.idx === idx ? tv : null
  const replaced = () => !!shown && tv !== shown
  let t
  try {
    t = await connect(hash)
    if (shown && tv === shown) { shown.t = t; shown.tAt = Date.now() }
    await whenReady(t)
  } catch (err) { if (gone()) return abandon(); if (replaced() || t?.__moved) return; endOpening(); forgetStart(); S.broke = key(hash, idx); toast(err.held ? err.message : gateClosed()?.text ?? 'Could not connect: ' + (err.message || err), 'bad'); closeTheater(true); RD.mounted?.sound(); return }
  if (gone()) return abandon()
  if (replaced()) return
  const f = t.files[idx]
  if (!f) { endOpening(); forgetStart(); S.broke = key(hash, idx); RD.mounted?.sound(); toast('That file isn’t in this torrent.', 'bad'); closeTheater(true); return }
  const kind = kindOf(f.path)
  if (kind === 'audio') return playAudio(t, idx, opening)
  endOpening()
  if (kind === 'video' || kind === 'image' || kind === 'text') return fillTheater(t, idx, kind)
  forgetStart()
  closeTheater(true)
  toast('No preview for this file type. Download it instead.')
}

/* ---- a song from a network whose bytes are not here (netwait.js decides what is said) ----
   It is not given to the element before the bridge serves its first byte: an element that gets "in line" for an answer
   says it cannot play the format, and the converter would be asked for a file of which nothing is here. */
const SONGW = { probe: null, key: '', at: 0, busy: false }
const netSong = hh => engine.mode === 'bridge' && !!netOf(hh)
const songWhole = (hh, i) => !!fileCache(hh, i)?.ready
const dlRow = (hh, i) => dlSnap()?.items.find(it => it.infoHash === hh)?.files.find(f => f.index === i) || null
function songWait (hh, i, idle = null) {
  return netWait({ whole: songWhole(hh, i), row: dlRow(hh, i), probe: SONGW.key === key(hh, i) ? SONGW.probe : null, person: lib.get(hh)?.nw?.s, net: netNow(netOf(hh))?.name || netOf(hh), closed: !!gateClosed(), idle })
}
/** The song now waits for its first byte; at: where it goes on from. */
function netHold (p, at = null) {
  Object.assign(p, { wait: true, at, speed: audio.playbackRate })
  SONGW.probe = null; SONGW.at = 0
  audio.onloadedmetadata = null
  audio.removeAttribute('src'); audio.load()
  syncPlayIcon(); drawState()
}
function netGo (p) {
  const f = S.live.get(p.hash)?.files?.[p.idx]
  if (!f) return
  p.wait = false
  const at = p.at
  // playAudio's own handler knows where a play that never loaded starts
  if (at != null) audio.onloadedmetadata = () => { audio.onloadedmetadata = null; audio.currentTime = at }
  else if (p.placed) audio.onloadedmetadata = p.placed
  if (convertFirst(f.path, type => audio.canPlayType(type))) dockConvert(S.live.get(p.hash), p.idx, !p.hold)
  else {
    audio.src = f.streamURL
    audio.playbackRate = p.speed || audio.playbackRate
    if (!p.hold) audio.play().catch(() => {})
  }
}
async function netTick () {
  const p = S.play
  if (!p?.wait || S.opening) return
  if (songWhole(p.hash, p.idx)) return netGo(p)
  if (SONGW.busy || Date.now() < SONGW.at) return
  SONGW.busy = true
  let r = null
  try { r = await probeStream(S.live.get(p.hash).files[p.idx].streamURL) } catch { /* not allowed to be read, or no longer loaded */ }
  SONGW.busy = false
  if (S.play !== p || !p.wait) return
  Object.assign(SONGW, { probe: r, key: key(p.hash, p.idx), at: Date.now() + Math.max(PROBE_MS, (r?.retry || 0) * 1000) })
  if (r?.ok) netGo(p)
  else if (r) passOn(p)
  drawState()
}
setInterval(netTick, 500)
/* A song whose turn came by itself, or by next, does not hold up the others: netwait.js holdOver decides. S.owed: the
   songs passed over that still wait, each played once, as soon as the one then running ends and it is ready; S.dead:
   those that are not to be had, so that a list that repeats comes to an end; S.turn: why the song asked for now was
   chosen. A press begins all of it anew. */
S.owed = []; S.dead = new Set(); S.turn = null
function howItStands (s) {
  if (!netSong(s.h) || songWhole(s.h, s.i)) return S.dead.has(key(s.h, s.i)) ? 'dead' : 'ready'
  const row = dlRow(s.h, s.i)
  const w = netWait({ row })
  if (S.dead.has(key(s.h, s.i)) || (w?.kind === 'failed' && !w.retry)) return 'dead'
  return row?.status === 'fetching' && row.have > 0 ? 'ready' : 'wait'
}
// the songs that would follow, each with the order and queue as they would be then
function followers (now) {
  const out = []; const seen = new Set([key(now.h, now.i), ...S.owed.map(s => key(s.h, s.i))])
  const { songs } = standsAt(now.order, true)
  const has = reachIn(now.order, true)
  let order = now.order; let queue = S.queue
  for (let n = songs.length + queue.length; n > 0; n--) {
    const to = PO.next(songs, order, modes(), has, queue)
    if (!to?.song || seen.has(key(to.song.h, to.song.i))) break
    seen.add(key(to.song.h, to.song.i))
    out.push(to)
    order = to.order; queue = to.queue
  }
  return out
}
const songName = s => lib.get(s.h)?.files?.[s.i]?.m?.title || 'The song'
function passOn (p) {
  if (!p.turn || p.at != null || p.hold) return
  const wait = songWait(p.hash, p.idx)
  if (!wait) return
  const dead = (wait.kind === 'failed' && !wait.retry) || wait.kind === 'gone'
  if (!dead && !['line', 'asking', 'signin', 'failed'].includes(wait.kind)) return
  if (dead) S.dead.add(key(p.hash, p.idx))
  const now = songNow()
  if (!now) return
  const later = followers(now)
  const way = holdOver(dead ? 'dead' : 'wait', later.map(t => howItStands(t.song)))
  if (!way) return
  const to = later[way.go]
  const why = p.turn
  p.turn = null // once: the next one is still opening
  if (dead) toast(`${songName(now)}: ${wait.detail}`)
  else toast(`${songName(now)} is in line and plays when it is here.`)
  S.owed.push(...(dead ? [] : [now.order.now]), ...way.owe.map(n => later[n].song))
  S.owed = S.owed.filter(s => !sameSong(s, to.song))
  S.queue = to.queue
  S.turn = { key: key(to.song.h, to.song.i), why }
  S.start.set(key(to.song.h, to.song.i), 0)
  // what was passed over was not played: previous goes to what was
  openFile(to.song.h, to.song.i, { ...to.order, back: now.order.back })
}
/** The song that was passed over and is due now, as a step of the order; with none ready and nothing else to follow, the first of them. */
function owedStep (now, to) {
  S.owed = S.owed.filter(s => howItStands(s) !== 'dead')
  const due = S.owed.find(s => howItStands(s) === 'ready') || (to?.song ? null : S.owed[0])
  if (!due) return to
  return { song: due, fresh: true, gone: 0, queue: S.queue, order: { ...now.order, now: due, back: [...now.order.back, now.order.now] } }
}

/** The element failed on a song that is not whole: the bridge's answer says whether it is the file's fault. */
async function netFailed (p) {
  if (p.asked) return
  p.asked = true
  const at = audioGuard.played ? audioGuard.place : null
  let r = null
  try { r = await probeStream(S.live.get(p.hash).files[p.idx].streamURL) } catch { /* as above */ }
  p.asked = false
  if (S.play !== p || !audio.error) return
  // its bytes are served and the element refuses all the same: once more, then as for any file
  if (r?.ok && p.retried) return audioFailed()
  if (r?.ok) p.retried = true
  if (at != null) p.hold = false
  netHold(p, at)
  Object.assign(SONGW, { probe: r, key: key(p.hash, p.idx), at: Date.now() + (r?.ok ? 0 : PROBE_MS) })
  drawState()
}
function tryAgain () {
  const p = S.play
  if (!p || !netSong(p.hash)) return
  if (dlRow(p.hash, p.idx)?.status === 'paused') engine.resumeDownload(p.hash, p.idx).catch(e => toast(bridgeError(e.status, e.message), 'bad'))
  if (!p.wait) netHold(p, audioGuard.played ? audioGuard.place : null)
  p.hold = false
  SONGW.at = 0; SONGW.probe = null
  netTick()
}

/* ---- video / image / text theater ---- */
const theater = $('#theater')
let tv = null // { video, hash, idx, saveAt, thumbed }
let theaterOpener = null // focus returns here when the theater closes
let untrapTheater = null

function openTheater (hash, idx) {
  setFull(false); shutPeers()
  disposeTheater()
  const e = lib.get(hash); const f = e.files[idx]
  S.video = { hash, idx }
  const loader = makeLoader()
  // phase 'start' until every step of the loader is done; then 'playing'. seek: { at, resume, since } while a
  // seek is being buffered. fx: the audio conversion's progress (stages.js `fix`).
  tv = {
    hash, idx, kind: f.m.kind, loader, stage: h('div', { class: 'stage held' }, loader.el),
    phase: 'start', wantPlay: true, seek: null, stall: false, stallAt: 0, verdict: null, fx: null, error: null, loaded: false,
    opened: Date.now(), recv: -1, recvAt: Date.now(), activeId: null, activeAt: Date.now(), noticeShown: false, noticeUntil: 0,
    codec: f.m.acodec || null, gone: new AbortController() // aborted when the player closes
  }
  tv.tracks = pluginTracks(tv)
  tv.headMark = makeMark()
  tv.peersIcon = peersIcon()
  tv.peersBtn = makePeersBtn(() => tv.phase === 'start' ? tv.loader.peersBtn.click() : togglePeers(tv.peersBtn, true))
  tv.overMark = makeMark(' mmover')
  tv.stage.append(tv.overMark.el)
  tv.moteLive = h('span', { class: 'sr', role: 'status', 'aria-live': 'polite' }) // its own: the loader's says the steps
  tv.pluginBtns = h('span', { class: 'pbtns' })
  drawPlayerActions(tv)
  tv.fixBtn = h('button', { class: 'btn sec sm', type: 'button', title: 'Convert the audio track on this device. Needed for AC3/DTS, which browsers cannot decode.', onclick: () => fixAudio(tv) }, 'fix audio')
  updateViewing()
  // Bridge only: where the bytes come from, the ranges already on disk, warm and keep.
  const viaBridge = engine.mode === 'bridge' && f.m.kind === 'video'
  if (viaBridge) {
    tv.srcLine = h('span', { class: 'srcline' })
    tv.diskCtl = h('span', { class: 'pdisk' })
    tv.spans = h('div', { class: 'spans' }); tv.head = h('i', { class: 'ph' })
    tv.stripText = h('span', { class: 'stxt' })
    tv.strip = h('div', { class: 'cstrip' },
      h('div', { class: 'track', role: 'img', 'aria-label': 'parts of the file on disk' }, tv.spans, tv.head), tv.stripText)
    refreshCache()
  }
  tv.prev = ib('prev', 'Previous', () => step(-1), { tip: 'Previous (p)' })
  tv.next = ib('next', 'Next', () => step(1), { tip: 'Next (n)' })
  const close = ib('close', 'Close', () => closeTheater(true), { tip: 'Close (Esc)' })
  theater.replaceChildren(
    h('header', {}, close,
      h('div', { class: 'tname' }, h('h2', { id: 'theater-title' }, f.m.label || f.p.split('/').pop()), h('div', { class: 'rsline' }, h('div', { class: 'rs' }, h('span', {}, e.n), chip(f.m.resolution), chip(f.m.source), chip(f.m.vcodec), tv.headMark.el), tv.peersBtn)),
      h('div', { class: 'ract' }, tv.prev, tv.next,
        ib('link', 'Share', () => openShare(hash, idx, tv.video && tv.video.currentTime > 5 ? tv.video.currentTime : 0)),
        ib('download', 'Download', () => saveFile(hash, idx)))),
    // replaceChildren writes a null out as the text "null"
    ...[tv.stage, tv.strip].filter(Boolean),
    loader.live, tv.moteLive, // not in the footer: a player that fills the window hides it, and what is hidden is not read out
    h('footer', {},
      f.m.kind === 'video' && tv.fixBtn,
      tv.pluginBtns,
      tv.srcLine || null,
      h('span', { style: { marginLeft: 'auto' } }, tv.diskCtl || null, f.m.show ? `${f.m.show} · S${f.m.season}E${f.m.episode} · ` : '', fmtBytes(f.l))))
  if (theater.hidden) {
    theaterOpener = document.activeElement
    untrapTheater = trapFocus(theater)
  }
  theater.hidden = false
  drawGateNote() // the reminder's line waits until the film is closed
  placeAsk()
  document.body.style.overflow = 'hidden'
  // not while a dialog is open above us: its close handler hands focus over (ui.js modal).
  // Focus goes to the theater itself, not to a button in it: a focused button owns Space and
  // swallows the arrows (keys.js onControl), so Space would close the player instead of pausing it.
  if (theaterTakesFocus(theater.contains(document.activeElement) || askbar.contains(document.activeElement), !$('#modal').hidden)) theater.focus()
  syncStep()
  const mine = tv
  mine.tick = setInterval(() => tickTheater(mine), 250)
  tickTheater(mine)
}

/* ---- the loader: one step list and one progress line, for the start and for seeks ---- */

function makeLoader () {
  const L = {}
  L.head = h('span', { class: 'lh' }); L.pos = h('span', { class: 'lpos' })
  L.mark = makeMark()
  L.swarm = makeSwarm()
  L.peersBtn = h('button', { class: 'link lpeers', type: 'button', hidden: true, onclick: () => { lib.setPref('swarm', lib.pref('swarm') !== 0 ? 0 : null); if (tv) tickTheater(tv) } })
  L.bar = h('i'); L.line = h('div', { class: 'lline', 'aria-hidden': 'true' }, L.bar)
  L.detail = h('p', { class: 'ldetail' })
  L.steps = h('ol', { class: 'lsteps' })
  L.acts = h('div', { class: 'lact' })
  L.el = h('div', { class: 'loader', hidden: true }, h('div', { class: 'lbox' }, L.swarm.el, h('div', { class: 'lhead' }, L.head, L.mark.el, L.pos), L.line, L.detail, L.steps, L.acts))
  // Announces step changes only, never the ticking numbers. Outside the loader so hiding it does not silence it.
  L.live = h('span', { class: 'sr', role: 'status', 'aria-live': 'polite' })
  return L
}

const CALM = matchMedia('(prefers-reduced-motion: reduce)')
const FORCED = matchMedia('(forced-colors: active)')
const calm = () => CALM.matches
// Once, when playback starts: the loader dissolves over the first frames instead of being cut (style.css .out).
function loaderOut (L) {
  L.gone = true
  L.el.inert = true
  L.el.classList.add('out')
  setTimeout(() => { if (L.el.classList.contains('out')) { L.el.hidden = true; L.el.classList.remove('out'); L.el.inert = false } }, 240)
}

// The swarm in the loader (swarm.js says what is drawn and where): the canvas, its size and its frames. A frame is
// asked for only while the picture is on screen in a visible page and motion is welcome; with reduced motion it is
// drawn once per sample. tick() runs with the loader's, end() when the film starts or the player closes. The peers' panel
// (below) has one too, never both at a time. side: how large, where it is not the loader's stage that says so.
const SWARM = { keyed: false } // this bridge has sent `swarm` before: a second without it is a lease on its way, not an older bridge
function makeSwarm (side = null) {
  const el = h('canvas', { class: 'lswarm', hidden: true, 'aria-hidden': 'true' })
  const ctx = el.getContext('2d')
  const idOf = wireIds()
  let M = newSwarm()
  let D = 0; let on = false; let over = false; let broken = false; let facts = null; let raf = 0; let last = 0
  let room = null; let src = null; let srcAt = 0; let mark = null; let local = null; let forced = null; let ink = null
  const colours = () => {
    const f = FORCED.matches
    if (ink && f === forced) return
    forced = f
    if (f) {
      const sys = name => { const p = h('i', { style: { color: name, forcedColorAdjust: 'none' }, hidden: true }); document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c }
      const text = sys('CanvasText'); const mark = sys('Highlight')
      ink = { line: text, ctl: text, text, dim: text, faint: text, accent: mark, hi: mark, lo: mark, back: sys('Canvas') }
      return
    }
    const css = getComputedStyle(document.documentElement); const v = k => css.getPropertyValue('--' + k).trim()
    ink = { line: v('line'), ctl: v('ctl'), text: v('text'), dim: v('dim'), faint: v('faint'), accent: v('accent'), hi: v('accent-hi'), lo: v('accent-lo'), back: '#000' }
  }
  // whatever goes wrong in here, the loader and the film go on without the picture
  const fail = e => { console.warn('swarm picture off:', e); broken = true; el.hidden = true; end() }
  let N = null // of a song from a network: the round picture of its search instead (netpicture.js)
  const paint = still => { try { if (N) return drawNet(ctx, N, performance.now(), netInk(), still); colours(); drawSwarm(ctx, M, performance.now(), D, ink, still) } catch (e) { fail(e) } }
  const sampleNet = mine => {
    const now = performance.now()
    const nw = lib.get(mine.hash)?.nw
    const d = FIND.picture()
    let owner = d?.owners.get(mine.hash)
    let list = d?.list
    let id = d?.id
    if (!owner || !list.some(p => p.key === owner)) { // after a reload, or another search since: the one who has it
      owner = `${nw.n}\n${nw.s}`
      list = [{ key: owner, name: String(nw.s), songs: 1, free: null, line: null, speed: null, album: false, find: null, title: '', of: 1, has: 1, finds: [] }]
      id = 'alone:' + mine.hash
    }
    if (N.geom.w !== D) resizeNet(N, geometry(D, D))
    beginNet(N, id, now - (N.search === id ? 0 : 10000)) // no ring goes out here: it went when the search began
    answerNet(N, list, now - 10000)
    setNet(N, gateClosed() ? 'stopped' : 'ready')
    fetchedNet(N, fetchesOf(dlSnap(), new Map([[mine.hash, owner]])), now)
    N.lit = new Set([owner])
    N.words = loaderWords(N, owner)
    paint(calm())
  }
  const stop = () => { if (raf) cancelAnimationFrame(raf); raf = 0 }
  const frame = t => {
    raf = requestAnimationFrame(frame)
    if (t - last < FRAME_MS - 2) return // a 60 Hz screen's second frame comes 33.3 ms after, give or take
    last = t
    paint(false)
  }
  // on, in sight and moving: frames run. Anything else: none is pending.
  const run = () => {
    if (!on || over || outOfSight() || calm() || (N && !netMoving(N, performance.now()))) return stop()
    if (!raf) raf = requestAnimationFrame(frame)
  }
  const fit = () => {
    const d = side ? side() : room ? swarmSize(room.w, room.h) : 0
    const px = Math.round(d * Math.min(2, devicePixelRatio || 1))
    if (d === D && (!d || el.width === px)) return
    D = d
    if (!d) return
    el.style.setProperty('--sw', d + 'px')
    el.width = el.height = px
    ctx.setTransform(px / d, 0, 0, px / d, 0, 0)
    if (on) paint(calm())
  }
  const sized = new ResizeObserver(([e]) => { room = { w: e.contentRect.width, h: e.contentRect.height }; fit(); if (tv?.loader.swarm.el === el) tickTheater(tv) })
  document.addEventListener('visibilitychange', run)
  // one sample a second: a message of the events stream, or the in-page connections
  const sample = mine => {
    const now = performance.now()
    const f = x => { facts = x; swarmStep(M, facts, now); if (calm()) paint(true) }
    if (engine.mode !== 'bridge') {
      if (now - srcAt < 1000) return
      srcAt = now
      const t = S.live.get(mine.hash)
      return f({ ...fromWires(t?.wires, idOf), down: t?.downloadSpeed || 0, moteAt: null })
    }
    const live = liveOf(mine.hash)
    const was = mark; mark = mine.mark && (mine.mark.giving ? 'giving' : 'by')
    // the stream is lost: the last sample stays, as the words keep their last numbers; only the mark may change
    if (!live && facts) {
      if (mark !== was || M.at == null) f({ ...facts, mark })
      return
    }
    // an older bridge's count is put right by `/state`, which comes between two messages: the dots follow the words at once
    const peers = live ? peersFor(mine.hash, live.peers).peers : 0
    if (live === src && !!mark === !!was && (live ? peers === facts?.n : now - srcAt < 1000)) {
      if (mark !== was) { swarmFollow(M, mark, now); if (calm()) paint(true) }
      return
    }
    const raw = swarmIn(mine.hash)
    if (raw) SWARM.keyed = true
    else if (live && SWARM.keyed && M.at == null && Date.now() - mine.opened < GAP_MS) return // not shown yet: wait for the lease
    src = live; srcAt = now
    f(sampleOf({ live: live && { ...live, swarm: raw }, peers, motes: motesIn(mine.hash), at: C.at || null, mark }))
  }
  const end = () => {
    over = true
    stop()
    sized.disconnect()
    document.removeEventListener('visibilitychange', run)
  }
  return {
    el,
    end,
    model: () => M, // read by the browser checks
    words: () => N?.words || null,
    tick (mine, r) {
      try { return this.look(mine, r) } catch (e) { fail(e); return '' }
    },
    look (mine, r) {
      if (over) return broken ? '' : null // no switch for a picture that cannot be drawn; else the last frame stays while the loader dissolves
      if (!room) { const b = mine.stage.getBoundingClientRect(); room = { w: b.width, h: b.height }; sized.observe(mine.stage) }
      fit()
      if (NETWORKS_OFFERED && netSong(mine.hash) && lib.get(mine.hash)?.nw?.s) {
        N ||= newNet(geometry(D || 2, D || 2))
        on = D > 0 && !songWhole(mine.hash, mine.idx)
        el.hidden = !on
        if (on && !outOfSight()) sampleNet(mine)
        el.classList.toggle('on', on)
        run()
        return ''
      }
      // decided once per load, when known: a file that is whole a moment later does not take the picture away
      const f = engine.mode === 'bridge' ? fileCache(mine.hash, mine.idx) : null
      if (local == null && (f || engine.mode !== 'bridge')) local = !!f?.ready
      const v = side ? { picture: D > 0, link: '' } : swarmShown({ on: lib.pref('swarm') !== 0, kind: mine.kind, local: !!local, compact: r.compact, size: D, done: r.done || !!r.error })
      if (on !== v.picture) {
        on = v.picture
        el.hidden = !on
        if (!on) { M = newSwarm(); src = null; srcAt = 0; el.classList.remove('on') }
      }
      if (on && !outOfSight()) sample(mine)
      // never before there is a sample: the words may name peers the picture does not know yet
      if (on && M.at != null && Date.now() - mine.opened >= SHOW_AFTER) el.classList.add('on')
      run()
      return v.link
    }
  }
}

/* ---- the peers' icon beside the details of what plays, and its panel with the same picture (peersicon.js) ---- */

const PEERS = { open: null } // the panel: { el, btn, film: over the player, else the dock, key, src, swarm, head, detail, side, timer }
const makePeersBtn = press => h('button', { class: 'peersb', type: 'button', hidden: true, 'aria-expanded': 'false', onclick: press }, h('b', { 'aria-hidden': 'true' }), [1, 2, 3].map(() => h('i', { 'aria-hidden': 'true' })))
function peersFacts (hash, idx) {
  const t = S.live.get(hash); const f = t?.ready ? t.files[idx] : null
  const bridge = engine.mode === 'bridge'
  const fs = bridge ? fileCache(hash, idx) : null
  return {
    key: key(hash, idx),
    bridge,
    known: !!fs,
    whole: bridge ? !!fs?.ready : !!f && f.length > 0 && f.downloaded >= f.length,
    ...peersFor(hash, t?.numPeers || 0),
    down: (bridge ? liveOf(hash)?.down : t?.downloadSpeed) || 0
  }
}
function drawPeersBtn (btn, { shown, coming }, whole, open) {
  btn.hidden = !shown
  btn.classList.toggle('coming', coming && !outOfSight())
  btn.setAttribute('aria-expanded', String(open))
  const name = iconName({ coming, whole })
  if (btn.title !== name) { btn.title = name; btn.setAttribute('aria-label', name) }
}
// While a film starts, the loader shows the picture: there the icon is its switch.
function filmPeers (mine, r) {
  if (mine.kind !== 'video') return
  const f = peersFacts(mine.hash, mine.idx)
  const v = mine.peersIcon(f, Date.now())
  const link = mine.phase === 'start' ? mine.loader.peersBtn : null
  const shown = !r.error && (link ? !link.hidden : v.shown)
  drawPeersBtn(mine.peersBtn, { shown, coming: v.coming }, f.whole, link ? link.textContent === 'hide peers' : PEERS.open?.btn === mine.peersBtn)
}
function dockPeers () {
  const at = S.opening || S.play
  if (dock.hidden || !at) { DS.peers.hidden = true; return }
  const f = peersFacts(at.hash, at.idx)
  const v = DS.peersIcon(f, Date.now())
  drawPeersBtn(DS.peers, { shown: v.shown || !!S.play?.wait, coming: v.coming && theater.hidden }, f.whole, PEERS.open?.btn === DS.peers)
}
function togglePeers (btn, film) {
  if (PEERS.open) return shutPeers()
  const p = PEERS.open = { btn, film, key: '', src: null, swarm: null, side: 0, head: h('p', { class: 'ph' }), detail: h('p', { class: 'pd' }) }
  p.again = h('button', { class: 'link', type: 'button', hidden: true, onclick: tryAgain }, 'try again')
  p.el = h('div', { class: 'peersp', id: 'peers-panel', role: 'group', 'aria-label': 'Peers' }, p.head, p.detail, p.again)
  document.body.append(p.el)
  btn.setAttribute('aria-expanded', 'true'); btn.setAttribute('aria-controls', 'peers-panel')
  // where the page under it cannot be used beside it, Back closes the panel, not what lies under it
  if (film || dock.classList.contains('full') || innerWidth <= 640) LAYERS.open(shutPeers)
  p.timer = setInterval(tickPeers, 250)
  tickPeers()
  restSoon()
}
function shutPeers () {
  const p = PEERS.open
  if (!p) return
  PEERS.open = null
  clearInterval(p.timer); p.swarm?.end(); p.el.remove()
  p.btn.setAttribute('aria-expanded', 'false'); p.btn.removeAttribute('aria-controls')
  LAYERS.shut(shutPeers)
  restSoon()
}
// What of the window the panel may cover: never the player's own buttons, nor a film's (the browser draws them at its foot).
function peersRoom (p) {
  if (p.film) { const r = tv.stage.getBoundingClientRect(); return { left: r.left + 8, top: r.top + 8, right: r.right - 8, bottom: r.bottom - 76 } }
  if (PV.on) { const r = PV.stage.getBoundingClientRect(); return { left: r.left + 8, top: r.top + 8, right: r.right - 8, bottom: r.bottom - 8 } }
  const full = dock.classList.contains('full')
  return { left: 8, top: full ? 72 : 8, right: document.documentElement.clientWidth - 8, bottom: (full ? dock.querySelector('.info') : dock).getBoundingClientRect().top - 8 }
}
function tickPeers () {
  const p = PEERS.open
  const at = p.film ? tv : S.opening || S.play
  if (!at || p.btn.hidden || !p.btn.isConnected) return shutPeers()
  const f = peersFacts(at.hash, at.idx)
  if (f.key !== p.key) { // the next song: a picture of its own
    p.key = f.key
    p.swarm?.end(); p.swarm?.el.remove()
    p.swarm = makeSwarm(() => p.side)
    p.el.prepend(p.swarm.el)
    p.src = { hash: at.hash, idx: at.idx, opened: 0, phase: 'playing', stage: p.el, mark: null }
  }
  if (p.film) p.src.mark = tv.mark; else markNow(p.src)
  const room = peersRoom(p)
  p.side = pictureSide(room)
  p.swarm.tick(p.src, {})
  const wait = !p.film && S.play?.wait ? songWait(at.hash, at.idx) : null
  const w = wait ? { head: wait.label, detail: wait.detail } : p.swarm.words() || panelWords({ ...f, opening: !p.film && !!S.opening })
  setText(p.head, w.head); setText(p.detail, w.detail)
  p.again.hidden = !wait?.retry
  const b = p.btn.getBoundingClientRect()
  const to = panelPlace({ room, w: p.el.offsetWidth, h: p.el.offsetHeight, x: b.left + b.width / 2, up: !p.film })
  Object.assign(p.el.style, { left: to.left + 'px', top: to.top + 'px' })
}
addEventListener('resize', () => { if (PEERS.open) tickPeers() }, { passive: true })

// The Mote mark (motemark.js): one place it can show. set(null) takes it away.
function makeMark (cls = '') {
  const name = h('b', { 'aria-hidden': 'true' }); const words = h('span', { class: 'sr' })
  const el = h('span', { class: 'mm' + cls, hidden: true }, h('i', { 'aria-hidden': 'true' }), name, words)
  let key = null
  return {
    el,
    set (m) {
      const k = m && m.state + m.words
      if (k === key) return
      key = k
      el.hidden = !m
      if (!m) return
      el.classList.toggle('giving', m.state === 'giving')
      el.title = m.said
      name.textContent = m.text; words.textContent = m.words
    }
  }
}
let moteSaid = null // the play (hash and file) a Mote was already announced in
// What the mark is now: read by the mark and by the picture's diamond, in the same tick as the words.
function markNow (mine) {
  const now = Date.now()
  const motes = motesIn(mine.hash)
  const giving = moteGiving(mine.hash, motes, now, motesAt(motes))
  const facts = markFacts({ fromMotes: motes, at: C.at, giving, whole: !!fileCache(mine.hash, mine.idx)?.ready, on: HL.on, fromMotesOn: HL.fromMotes }, now)
  mine.giving = facts.giving
  mine.mark = markHold(mine.mark, facts, now, mine.phase === 'playing')
}
// The mark while loading (the loader's head), while playing (the header), and over a film that fills the window.
// loading: the loader is on screen, over the picture or before it.
function renderMark (mine, loading) {
  const now = Date.now()
  const playing = mine.phase === 'playing'
  const m = mine.mark && moteMark({ attached: true, giving: mine.mark.giving, name: lenderName(R.list, R.listings, mine.hash) })
  const fill = theater.classList.contains('fill')
  // the hand-over: the mark walks from the loader to its place in the header
  const from = playing && !mine.handed && !fill && m && !calm() && !mine.loader.mark.el.hidden ? mine.loader.mark.el.getBoundingClientRect() : null
  if (playing) mine.handed = true
  mine.loader.mark.set(!playing || fill ? m : null)
  mine.headMark.set(playing ? m : null)
  if (from?.width) {
    const to = mine.headMark.el.getBoundingClientRect()
    const el = mine.headMark.el; const land = () => el.classList.remove('walk')
    el.classList.add('walk') // it crosses the picture and the buttons: not a thing to click on its way
    const walk = el.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: 'none' }], { duration: 400, easing: 'cubic-bezier(.1, .9, .2, 1)' })
    walk.onfinish = walk.oncancel = land
  }
  if (playing) {
    const v = mine.video
    mine.over = overDue(mine.over, { fill, giving: mine.giving, paused: !!v && v.paused && !v.ended }, now)
  }
  const over = !!m && !loading && !!mine.over?.on
  if (over) mine.overMark.set(m) // its words stay while it fades out
  mine.overMark.el.classList.toggle('on', over)
  if (m?.state === 'giving' && moteSaid !== key(mine.hash, mine.idx)) { moteSaid = key(mine.hash, mine.idx); mine.moteLive.textContent = m.said }
}

const setText = (el, text) => { if (el.textContent !== text) el.textContent = text }
const STATE_WORD = { done: 'done', active: 'in progress', pending: 'waiting', failed: 'failed' }

function renderLoader (mine, r, show) {
  const L = mine.loader
  mine.stage.classList.toggle('held', mine.phase === 'start' && !r.error)
  if (r.announce !== L.said) { L.said = r.announce; L.live.textContent = r.announce }
  if (!show && !L.el.hidden && mine.phase === 'playing' && !L.gone && !calm()) return loaderOut(L)
  if (show) { L.el.classList.remove('out'); L.el.inert = false }
  if (!L.el.classList.contains('out')) {
    L.el.hidden = !show
    if (mine.phase === 'playing') { L.swarm.el.remove(); L.peersBtn.hidden = true } // never again in this play
  }
  if (!show) return
  const notice = r.done && r.notice
  L.el.classList.toggle('compact', r.compact || r.done)
  setText(L.head, r.headline)
  setText(L.pos, r.position && r.position.of > 1 ? `${r.position.n} of ${r.position.of}` : '')
  setText(L.detail, notice || r.detail)
  const act = r.steps.find(s => s.state === 'active')
  L.detail.classList.toggle('warn', !!(act?.warn || r.error || notice))
  L.line.hidden = !!r.error || !!notice
  L.line.classList.toggle('ind', r.fraction == null && !r.done)
  L.bar.style.width = r.fraction != null ? (r.fraction * 100).toFixed(1) + '%' : ''
  L.steps.hidden = r.compact || r.done
  const stepKey = r.steps.map(s => s.id + s.state + s.label).join('|')
  if (stepKey !== L.stepKey) {
    L.stepKey = stepKey
    L.steps.replaceChildren(...r.steps.map(s => h('li', { class: s.state, data: { id: s.id } },
      h('span', { class: 'mk', 'aria-hidden': 'true' }), h('span', { class: 'll' }, s.label, h('span', { class: 'sr' }, ', ' + STATE_WORD[s.state])), h('span', { class: 'ld' }))))
  }
  for (const s of r.steps) {
    const li = L.steps.querySelector(`[data-id="${s.id}"] .ld`)
    if (li) setText(li, s.state === 'done' ? s.detail : s.state === 'failed' ? 'failed' : '')
  }
  const actKey = r.actions.join() + r.hint
  if (actKey !== L.actKey) {
    L.actKey = actKey
    L.acts.replaceChildren(...[
      r.hint === 'bridge' && setupLink(),
      r.actions.includes('skip-audio') && h('button', { class: 'btn sec sm', type: 'button', onclick: () => skipAudio(mine) }, 'play without sound'),
      r.actions.includes('close') && h('button', { class: 'btn sec sm', type: 'button', onclick: () => closeTheater(true) }, 'cancel'),
      L.peersBtn
    ].filter(Boolean))
  }
}

// stream health's score and seeders for the loader's "few people share this" (stages.js), when known
function loaderHealth (hh) {
  const n = healthScore(hh)
  return n == null ? null : { score: n, seeders: HL.cache.get(hh)?.facts.s ?? null }
}
// Everything the loader needs to know, as plain values (stages.js turns them into steps).
function factsOf (mine) {
  const t = S.live.get(mine.hash)
  const f = t?.ready ? t.files[mine.idx] : null
  const now = Date.now()
  const fs = engine.mode === 'bridge' ? fileCache(mine.hash, mine.idx) : null
  const sv = liveOf(mine.hash)?.serving?.[mine.idx]
  const received = f?.downloaded || 0
  if (received !== mine.recv) { mine.recv = received; mine.recvAt = now }
  const player = mine.player && !mine.player.closed ? mine.player : null
  const seek = mine.seek ? { at: mine.seek.at } : mine.phase === 'playing' && (mine.stall || player?.holding) ? { at: null } : null
  let fix = mine.fx ? { ...mine.fx, codec: mine.codec } : null
  if (seek) fix = player ? { phase: 'convert', ready: player.ahead(), need: AUDIO_AHEAD } : null
  else if (player && fix?.phase === 'convert') fix.ready = player.ahead()
  return {
    kind: mine.kind,
    mode: engine.mode === 'bridge' ? 'bridge' : 'webrtc',
    offline: !navigator.onLine,
    seek,
    ...peersFor(mine.hash, t?.numPeers || 0),
    waited: (now - (t?.__t0 || mine.opened)) / 1000,
    metadata: !!t?.ready,
    received,
    size: f?.length || 0,
    speed: t?.downloadSpeed || 0,
    idle: (now - Math.max(mine.recvAt, mine.activeAt)) / 1000,
    media: mine.kind === 'video' ? mediaFacts(mine.video) : mine.loaded ? { ready: true } : null,
    audio: mine.verdict,
    fix,
    error: mine.error,
    local: fs?.ready ? (fs.state === 'kept' ? 'kept' : 'cache') : null,
    fallback: engine.mode === 'bridge' && cacheTorrent(mine.hash)?.fallback === true,
    publicTrackers: engine.mode === 'bridge' && cacheTorrent(mine.hash)?.publicTrackers === true,
    source: sv ? (sv.waiting ? 'waiting' : sv.source) : null,
    closed: gateClosed(),
    unreached: noTrackers(mine.hash),
    pieceWait: sv?.waited || 0,
    health: loaderHealth(mine.hash)
  }
}

// Runs four times a second while the theater is open, and on the events that matter. Starts playback
// once the start pipeline is done, resumes it once a seek's is.
function tickTheater (mine) {
  if (tv !== mine) return clearInterval(mine.tick)
  watchTorrent(mine)
  if (tv !== mine) return
  const r = pipeline(factsOf(mine))
  const now = Date.now()
  const act = r.steps.find(s => s.state === 'active')?.id || null
  if (act !== mine.activeId) { mine.activeId = act; mine.activeAt = now }
  const v = mine.video
  if (r.done && mine.phase === 'start' && (v || mine.kind !== 'video')) {
    mine.phase = 'playing'
    mine.loader.swarm.end() // not one more frame of it once the film decodes
    if (REOPEN.key === key(mine.hash, mine.idx)) REOPEN.key = null
    if (v && mine.wantPlay) { mine.wantPlay = false; v.play().catch(() => {}) } // may be refused without a user gesture: the controls are there
  } else if (r.done && mine.seek) {
    const go = mine.seek.resume
    mine.seek = null
    if (go) v.play().catch(() => {})
  }
  if (r.notice && !mine.noticeShown) { mine.noticeShown = true; mine.noticeUntil = now + 6000 }
  // a seek inside what is already buffered finishes at once: do not flash the loader for it
  const since = mine.seek ? mine.seek.since : mine.stall ? mine.stallAt : 0
  // only while something is actually being waited for: ordinary playback with a short buffer is not loading
  const busy = mine.phase === 'start' || !!mine.seek || !!mine.stall || !!mine.player?.holding
  const show = !!r.error || (busy && !r.done && (mine.phase === 'start' || now - since > 300)) || (r.done && now < mine.noticeUntil)
  markNow(mine)
  const word = mine.loader.swarm.tick(mine, r)
  if (word != null) { mine.loader.peersBtn.hidden = !word; setText(mine.loader.peersBtn, word || mine.loader.peersBtn.textContent) }
  filmPeers(mine, r)
  renderLoader(mine, r, show)
  renderMark(mine, show)
  renderPlayerDisk(mine)
  return r
}

// The safety net under the player: before its file is shown it must wait on a torrent object that still
// gets events. One that was let go of, deferred, replaced or dropped by the engine, or one whose file
// details never came although the bridge has the torrent, is opened again (handles.js reopenWhy), a few
// times per file at most.
const REOPEN = { key: null, n: 0 }
function watchTorrent (mine) {
  if (mine.phase !== 'start' || mine.video || mine.loaded || mine.error || !mine.t) return
  const k = key(mine.hash, mine.idx)
  const why = reopenWhy({
    shown: mine.t,
    current: S.live.get(mine.hash) || null,
    tracked: engine.tracks(mine.t),
    known: engine.mode === 'bridge' && !!engine.liveStats(mine.hash),
    waited: (Date.now() - (mine.tAt || Date.now())) / 1000,
    tries: REOPEN.key === k ? REOPEN.n : 0
  })
  if (!why) return
  REOPEN.n = REOPEN.key === k ? REOPEN.n + 1 : 1
  REOPEN.key = k
  console.warn('player: opening the torrent again (' + why + ')')
  const t = mine.t
  mine.t = null
  if (S.live.get(mine.hash) === t) S.live.delete(mine.hash)
  if (!t.destroyed) engine.destroy(t)
  openAgain(mine)
}

// What the bridge answers for a file's first byte: whether it serves it, and if not, why.
async function probeStream (url) {
  try {
    const r = await fetch(url, { headers: { Range: 'bytes=0-0' }, signal: AbortSignal.timeout(5000) })
    // the status comes before the body: served means the byte itself arrived (within the same 5 s)
    if (r.ok) return (await r.arrayBuffer()).byteLength > 0 ? { ok: true, status: r.status } : { ok: false, status: 0 }
    const st = r.headers.get('x-mote-status')
    return { ok: false, status: r.status, word: st, error: st === 'error', busy: st === 'busy', retry: Number(r.headers.get('retry-after')) || 0, text: await r.text().catch(() => '') }
  } catch { return { ok: false, status: 0 } }
}

// The player's view of the cache: the ranges on disk along the seek bar, where the bytes come from
// right now (cache or peers), and warm/keep. Deleting and un-keeping stay in the torrent view: the
// bridge refuses to move a file that is being read.
const PLAYER_ACTIONS = new Set(['warm', 'keep', 'stopWarm', 'stopKeep'])
function renderPlayerDisk (mine, force = false) {
  if (tv !== mine || !mine.strip) return
  const live = liveFor(mine.hash)
  const fs = fileCache(mine.hash, mine.idx)
  setText(mine.srcLine, servingLine(live?.serving?.[mine.idx] || null, live, fs).text)
  const c = controls()
  const acts = c === 'controls' && fs ? fileActions(fs).filter(a => PLAYER_ACTIONS.has(a.id)) : []
  const held = heldFor(dlSnap(), mine.hash, mine.idx)
  const k = c + (fs?.state || '') + acts.map(a => a.id).join() + held
  if (k !== mine.diskKey) {
    mine.diskKey = k
    const name = lib.get(mine.hash)?.files?.[mine.idx]?.m.label || 'this file'
    mine.diskCtl.replaceChildren(...[
      held && h('span', { class: 'cs', role: 'status' }, LABEL.held),
      held && h('button', { class: 'link', type: 'button', 'aria-label': 'resume: ' + name, onclick: () => holdAction('resume', mine.hash, mine.idx) }, 'resume'),
      fs && (fs.state === 'cached' || fs.state === 'kept') && h('span', { class: 'cs ' + fs.state }, fileWords(fs).label),
      ...acts.map(a => h('button', { class: 'link', type: 'button', title: a.tip, 'aria-label': a.label + ': ' + name, onclick: () => setMode(mine.hash, mine.idx, a.mode) }, a.label))
    ].filter(Boolean))
  }
  const now = Date.now()
  if ((force || now - (mine.haveAt || 0) > (away ? 60e3 : 3000)) && !mine.haveBusy) { // out of the app's sight it only costs
    mine.haveAt = now; mine.haveBusy = true
    engine.cacheHave(mine.hash, mine.idx).then(r => { if (!r.checking || !mine.have) mine.have = r }, () => {}).finally(() => { mine.haveBusy = false; drawStrip(mine) })
  }
  drawStrip(mine)
}

function drawStrip (mine) {
  if (tv !== mine || !mine.strip) return
  const v = mine.video
  if (v && isFinite(v.duration) && v.duration > 0) mine.head.style.left = (v.currentTime / v.duration * 100).toFixed(2) + '%'
  const hv = mine.have
  if (!hv) return
  const sig = JSON.stringify(hv.ranges) + hv.length + (hv.checking ? 'c' : '')
  if (sig === mine.stripKey) return
  mine.stripKey = sig
  const { spans, fraction } = haveSpans(hv.ranges, hv.length)
  mine.spans.replaceChildren(...spans.map(([l, w]) => h('i', { style: { left: (l * 100).toFixed(3) + '%', width: (w * 100).toFixed(3) + '%' } })))
  const words = hv.checking ? 'checking data on disk' : `${pct(fraction)} on disk`
  setText(mine.stripText, words)
  mine.strip.querySelector('.track').setAttribute('aria-label', 'parts of the file on disk: ' + words)
}

// Previous/next in catalog order: the next episode may be in another torrent, the next track on
// another disc. Files outside the catalog step through their own torrent.
const around = (hash, idx) => neighbors(localCat(), { h: hash, i: idx })
function syncStep () {
  if (!tv) return
  const { prev, next } = around(tv.hash, tv.idx)
  tv.prev.disabled = !prev; tv.next.disabled = !next
}
// alone: nobody pressed for it
function step (d, alone = false) {
  if (!tv) return
  const n = around(tv.hash, tv.idx)[d < 0 ? 'prev' : 'next']
  if (n && !alone) started(n.h, n.i)
  if (n) location.hash = href.torrent(n.h, n.i)
}

// The card when a video ends: the next episode or part plays after a short count (watching.js), unless
// any key or press stops it or the autonext preference is off; the next film of a collection is only offered.
function offerNext (mine) {
  // the library's own catalog: never an episode or part only another bridge has
  const next = upNext(localCat(), { h: mine.hash, i: mine.idx })
  if (tv !== mine) return
  if (!next) {
    // other videos (lectures, clips) go on to the torrent's next file, as they always did
    const type = lib.get(mine.hash)?.files?.[mine.idx]?.m?.type
    const after = around(mine.hash, mine.idx).next
    if (type !== 'movie' && type !== 'episode' && after && chosenNet(after.h, after.i)) step(1, true)
    return
  }
  mine.upnext = startCountdown(next, Date.now(), { auto: playsAlone(next, lib.pref('autonext') !== 0, chosenNet) })
  clearInterval(mine.upTick)
  mine.upTick = setInterval(() => drawUpNext(mine), 250)
  drawUpNext(mine)
  mine.upCard?.querySelector('.btn')?.focus({ preventScroll: true })
}
function drawUpNext (mine) {
  const r = countdown(tv === mine ? mine.upnext : null, Date.now())
  if (!r.show) { clearInterval(mine.upTick); mine.upCard?.remove(); mine.upCard = null; return }
  if (r.fire) return playNext(mine, true)
  const x = mine.upnext
  const counting = r.left != null
  const autoOn = lib.pref('autonext') !== 0
  // built once and changed in place: a button rebuilt under the pointer loses the press that was on it
  if (!mine.upCard) {
    const card = mine.upCard = h('div', { class: 'upnext', role: 'group', 'aria-labelledby': 'upnext-line' },
      h('p', { class: 'un-line', id: 'upnext-line' }),
      h('p', { class: 'un-count', 'aria-hidden': 'true' }),
      h('div', { class: 'actions' },
        h('button', { class: 'btn sm', type: 'button', data: { k: 'upnext-play' }, onclick: () => playNext(mine) }, [icon('play'), 'play now']),
        h('button', { class: 'btn sec sm un-stop', type: 'button', onclick: () => { mine.upnext = null; drawUpNext(mine); tv?.video?.focus?.() } })),
      h('button', { class: 'link un-auto', type: 'button', onclick: () => { const on = lib.pref('autonext') !== 0; lib.setPref('autonext', on ? 0 : null); mine.upnext = { ...mine.upnext, auto: playsAlone(mine.upnext.next, !on && !mine.upnext.cancelled, chosenNet) }; drawUpNext(mine) } }))
    mine.stage.append(card)
  }
  const card = mine.upCard
  const set = (sel, text) => { const el = card.querySelector(sel); if (el.textContent !== text) el.textContent = text; return el }
  set('.un-line', upNextLine(x.next))
  set('.un-count', counting ? 'plays in ' + r.left + ' s' : '').hidden = !counting
  set('.un-stop', counting ? 'cancel' : 'close')
  set('.un-auto', autoOn ? 'don\u2019t play the next one by itself' : 'play the next one by itself').hidden = x.next.auto === false
}
// alone: the count came to its end
function playNext (mine, alone = false) {
  const x = mine.upnext
  if (x && !alone) started(x.next.ref.h, x.next.ref.i)
  mine.upnext = null
  drawUpNext(mine)
  if (x && tv === mine) location.hash = href.torrent(x.next.ref.h, x.next.ref.i)
}
// any key or press while the count runs stops it: whoever is there decides
for (const type of ['keydown', 'pointerdown']) {
  // a press on one of the card's buttons is its own decision (play now, cancel), not a stop; other keys there
  // (focus starts on play now) still stop the count
  theater.addEventListener(type, e => { if (tv?.upCard?.contains(e.target) && (type === 'pointerdown' || e.key === 'Enter' || e.key === ' ')) return; if (tv?.upnext && !tv.upnext.cancelled && tv.upnext.auto) { tv.upnext = cancelCountdown(tv.upnext); drawUpNext(tv) } }, true)
}

async function fillTheater (t, idx, kind) {
  if (!tv || tv.hash !== t.infoHash || tv.idx !== idx) openTheater(t.infoHash, idx)
  const f = t.files[idx]
  const url = f.streamURL
  const mine = tv
  if (kind === 'image') {
    const img = h('img', { src: url, alt: f.name })
    img.onload = () => { mine.loaded = true; tickTheater(mine) }
    img.onerror = () => { mine.error = 'This image could not be shown.'; tickTheater(mine) }
    mine.stage.append(img); return
  }
  if (kind === 'text') {
    try { const b = await readRange(f, 0, 1 << 20, 30000); mine.stage.append(h('pre', {}, new TextDecoder().decode(b))); mine.loaded = true } catch { mine.error = 'Could not read this file.' }
    tickTheater(mine)
    return
  }
  if (mine.video) return
  const v = h('video', { controls: true, playsinline: true, preload: 'auto', crossorigin: 'anonymous' })
  mine.video = v
  mine.tracks.attach() // subtitles a plugin supplied while the file was still being found
  for (const ev of ['play', 'pause', 'ended']) v.addEventListener(ev, () => updateViewing())
  // Nothing plays until the loader's steps are done: a play before that (autoplay, a key, the
  // controls) is remembered and honoured when they are.
  v.addEventListener('play', () => {
    if (mine.phase !== 'start' && !mine.seek) return
    if (mine.seek) mine.seek.resume = true; else mine.wantPlay = true
    v.pause()
    tickTheater(mine)
  })
  // After a seek, hold playback until the new position is buffered (and converted, when converting).
  v.addEventListener('seeking', () => {
    if (mine.phase !== 'playing') return
    mine.stall = false
    if (mine.seek) mine.seek.at = v.currentTime
    else mine.seek = { at: v.currentTime, resume: !v.paused, since: Date.now() }
    if (!v.paused) v.pause()
  })
  v.addEventListener('seeked', () => tickTheater(mine))
  v.addEventListener('waiting', () => { if (mine.phase === 'playing' && !mine.seek && !v.seeking && !mine.stall) { mine.stall = true; mine.stallAt = Date.now() } })
  v.addEventListener('playing', () => {
    mine.stall = false
    if (!mine.watch) mine.watch = setInterval(() => watchAudio(t, idx, v, mine), 1000)
  })
  // A stream can stop delivering, with an error or without one: load it again where it was.
  const reload = async (delay = 0) => {
    const was = v.currentTime; const rate = v.playbackRate; const playing = !v.paused
    let at = v.readyState ? was : mine.guard.place // nothing loaded: the element has lost its place
    console.warn('stream lost: loading it again at', at)
    mine.stall = true; mine.stallAt = Date.now()
    await sleep(0)
    const byBrowser = playing && v.paused // Chrome pauses a video with controls when it fails
    await sleep(delay)
    await engine.readyToStream().catch(() => {})
    if (tv !== mine) return
    if (v.currentTime !== was) at = v.currentTime // a seek while waiting wins, and so does a pause
    // nor is it the viewer's pause when the converter holds the video to catch up
    const go = byBrowser || (mine.player?.holding ? mine.player.want : !v.paused)
    S.exact.set(key(t.infoHash, idx), at)
    v.src = f.streamURL
    v.playbackRate = rate
    if (go) v.play().catch(() => {})
  }
  mine.guard = createStreamGuard()
  // paused under bridge: no data is coming on purpose, so the stall guard must not reload the player
  mine.alive = setInterval(() => { if (!heldFor(dlSnap(), mine.hash, mine.idx) && mine.guard.sample({ t: v.currentTime, playing: mine.phase === 'playing' && !mine.seek && !v.paused && !v.ended && !v.error, now: Date.now() })) reload() }, 1000)
  v.addEventListener('error', () => {
    if (!mediaFailed(v)) return
    const wait = mine.phase === 'playing' ? mine.guard.error() : null
    if (wait != null) return void reload(wait)
    // the element says nothing about why: through the bridge its own word comes first (stages.js playError)
    const bridged = engine.mode === 'bridge'
    const say = probe => {
      if (tv !== mine) return
      mine.error = playError({ played: mine.guard.played, ext: f.name.split('.').pop(), mode: bridged ? 'bridge' : 'webrtc', err: bridged ? engine.liveStats(t.infoHash)?.err || null : null, probe })
      tickTheater(mine)
    }
    // after it played too: a refused read (too many open, 503 busy) is not the file's fault
    if (!bridged) return say(null)
    probeStream(url).then(say)
  })
  v.addEventListener('loadedmetadata', () => {
    const e = lib.get(t.infoHash); const rec = e?.files?.[idx]
    if (rec) lib.learn(t.infoHash, idx, { dur: Math.round(v.duration), w: v.videoWidth, h: v.videoHeight, resolution: !rec.m.resolution && v.videoHeight ? v.videoHeight + 'p' : null })
    const k = key(t.infoHash, idx)
    const p = e?.pos?.[idx]
    // after a long time away, a few seconds before the place it was left (watching.js resumeAt)
    const saved = p ? resumeAt(p[0], v.duration, Date.now() - (p[2] || 0) * 1000) : undefined
    const at = startAt({ exact: S.exact.get(k), start: S.start.get(k), saved, duration: v.duration })
    if (at != null) v.currentTime = at
    S.start.delete(k); S.exact.delete(k)
  })
  v.addEventListener('timeupdate', () => {
    const now = Date.now()
    if (!mine.saveAt || now - mine.saveAt > 5000) { mine.saveAt = now; lib.setProgress(t.infoHash, idx, v.currentTime, v.duration) }
    if (!mine.thumbed && v.currentTime > 3 && v.videoWidth) { mine.thumbed = true; captureThumb(t.infoHash, idx, v) }
  })
  v.addEventListener('ended', () => { lib.setProgress(t.infoHash, idx, v.duration, v.duration); offerNext(mine) })
  v.addEventListener('play', () => { if (mine.upnext) { mine.upnext = null; drawUpNext(mine) } })
  await engine.readyToStream().catch(() => {})
  if (tv !== mine) return
  v.src = url
  mine.stage.prepend(v)
  loadSubtitles(t, idx, v)

  // Decide BEFORE anything plays whether the browser can decode this file's audio.
  const verdict = await soundVerdict({
    header: signal => MKV.test(f.path) ? headerAudio(f, signal) : Promise.resolve(null),
    probe: signal => probeAudio(url, signal, () => tv !== mine),
    ready: hasMetadata(v, mine.gone.signal),
    signal: mine.gone.signal
  })
  if (tv !== mine) return
  mine.verdict = verdict
  if (verdict === 'silent' || (verdict === 'unknown' && hintsUndecodableAudio(f.path))) fixAudio(mine, true)
  tickTheater(mine)
}

const MKV = /\.(mkv|mka|webm)$/i
const canPlay = mime => !!document.createElement('video').canPlayType(mime) || !!globalThis.MediaSource?.isTypeSupported(mime)
// A Matroska file names its codecs in its first bytes: no need to play it to know (audioguard.js).
async function headerAudio (f, signal) {
  const { audioCodecs } = await import('./mkv.js')
  return headerVerdict(await audioCodecs((start, n) => readRange(f, start, start + n - 1, 120000, signal), f.length), canPlay)
}

// Play the file muted in a hidden element and see whether any audio gets decoded.
// Chromium: webkitAudioDecodedByteCount; Firefox: mozHasAudio. 'unknown' elsewhere. The 9 s budget
// starts once the element has data: with slow peers the first frame can take far longer than that.
async function probeAudio (url, signal, gone, maxMs = 9000) {
  const p = document.createElement('video')
  const moz = 'mozHasAudio' in p
  if (p.webkitAudioDecodedByteCount === undefined && !moz) return 'unknown'
  p.muted = true; p.preload = 'auto'; p.crossOrigin = 'anonymous'; p.playsInline = true
  p.style.cssText = 'position:fixed;left:-9999px;width:2px;height:2px;opacity:0;pointer-events:none'
  document.body.append(p)
  const end = () => { p.pause(); p.removeAttribute('src'); p.load(); p.remove() } // also ends a play() still waiting for data
  signal.addEventListener('abort', end, { once: true })
  try {
    p.src = url
    await p.play().catch(() => {})
    const begun = Date.now()
    let t0 = begun
    while (!signal.aborted && !gone() && Date.now() - begun < 300000) {
      await sleep(250)
      if (p.error) return 'unknown'
      if (moz) { if (p.readyState >= 1) return p.mozHasAudio ? 'ok' : 'silent'; continue }
      if (p.readyState < 2) { t0 = Date.now(); continue }
      if (p.webkitAudioDecodedByteCount > 0) return 'ok'
      if (p.currentTime > 1.5) return 'silent' // 1.5 s of video decoded and not one byte of audio
      if (Date.now() - t0 > maxMs) return 'unknown'
    }
    return 'unknown'
  } finally { signal.removeEventListener('abort', end); end() }
}

// Mid-playback safety net (probe inconclusive, or the audio vanished later).
function watchAudio (t, idx, v, mine) {
  if (tv !== mine) return clearInterval(mine.watch)
  if (mine.fixing || mine.player || mine.autoTried || mine.phase !== 'playing' || mine.seek || v.paused || v.currentTime < 3) return
  let silent
  if (v.webkitAudioDecodedByteCount !== undefined) silent = v.webkitAudioDecodedByteCount === 0
  else if (v.mozHasAudio === false) silent = true
  else silent = hintsUndecodableAudio(t.files[idx]?.path)
  if (!silent) {
    if (v.webkitAudioDecodedByteCount === undefined) { if (v.currentTime > 12) clearInterval(mine.watch); return }
    const act = (mine.sound ||= createSoundWatch()).sample({ t: v.currentTime, bytes: v.webkitAudioDecodedByteCount, duration: v.duration })
    if (act === 'nudge') v.currentTime = Math.max(0, v.currentTime - 0.1)
    if (act !== 'convert') return
  }
  mine.autoTried = true; clearInterval(mine.watch)
  fixAudio(mine, false) // the loader comes back and says why
}

// Copy the file into temporary OPFS, then PcmPlayer (ffmpeg.wasm) converts its first audio track chunk by chunk.
// The loader holds video + audio until ~20 s of converted audio is ahead of the playhead; the player holds
// again if it runs low. Progress is reported as structured facts (stages.js words them).
const MAX_MKV_HEAD = 64 * 1024 * 1024 // header (incl. attachments) kept in memory for in-place conversion

// Where the converter reads a file. Matroska carries an index and ASF has packets of one size, so only the
// seconds around the playhead need fetching (asf.js, mkv.js). Anything else (or a file whose index is no
// use) is copied whole into temporary storage first, which is slow: `name` is that copy's OPFS name, which
// the caller removes. still(): the caller still wants it. needLength: a slice must also tell the file's
// length (the dock's stand-in). -> a PcmPlayer source: { slicer } or a File
async function convertSource (f, { kind, signal, set, name, still = () => true, needLength = false }) {
  const raw = (start, length, { ms = 120000 } = {}) => readRange(f, start, start + length - 1, ms, signal) // rejects once cancelled
  const read = exactReader(raw)
  const quiet = e => { if (e.name === 'AbortError') throw e; return null }
  if (kind === 'mkv') {
    set({ phase: 'index' })
    const [mkv, fx] = await Promise.all([import('./mkv.js'), import('./fixaudio.js')])
    const index = await mkv.indexMkv(raw, f.length).catch(quiet)
    // An index whose cue points are too far apart would need huge reads: copy the file instead.
    if (index && index.head <= MAX_MKV_HEAD && mkv.largestRange(index, fx.CH) <= mkv.MAX_SLICE) {
      const slicer = mkv.mkvSlicer(index, read)
      if (!needLength || sliceUsable(slicer)) return { slicer } // no length in it: ffmpeg reads one from a copy
    }
  }
  if (kind === 'asf') {
    set({ phase: 'index' })
    const info = await readAsf(read, f.length).catch(quiet)
    if (info) return { slicer: asfSlicer(info, read) }
  }
  if (!still() || signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
  await holdTemp(name) // before the file exists: another tab's start-up must not remove it
  const root = await navigator.storage.getDirectory()
  const fh = await root.getFileHandle(name, { create: true })
  const w = await fh.createWritable()
  let n = 0
  set({ phase: 'copy', done: 0, total: f.length })
  const counter = new TransformStream({ transform (c, ctl) { n += c.length; set({ phase: 'copy', done: n, total: f.length }); ctl.enqueue(c) } })
  await f.stream().pipeThrough(counter).pipeTo(w, { signal })
  return fh.getFile()
}
// Temporary copies (dockaudio.js tempName): a name of this tab's for each copy, and a Web Lock held while it is in use.
const TAB = globalThis.crypto?.randomUUID?.().slice(0, 8) || Math.random().toString(36).slice(2, 10)
let tempSeq = 0
const newTemp = (hash, idx, dock = false) => tempName({ tab: `${TAB}${(++tempSeq).toString(36)}`, hash, idx, dock })
const tempHolds = new Map() // name -> releases its lock
function holdTemp (name) {
  if (!navigator.locks || tempHolds.has(name)) return Promise.resolve()
  return new Promise(granted => {
    navigator.locks.request(tempLock(name), () => new Promise(release => { tempHolds.set(name, release); granted() })).catch(() => granted())
  })
}
const removeOpfs = name => navigator.storage.getDirectory().then(r => r.removeEntry(name)).catch(() => {})
  .finally(() => { tempHolds.get(name)?.(); tempHolds.delete(name) })

async function fixAudio (mine, auto = false) {
  if (!mine?.video) return
  if (mine.error || mine.video.error) return // no picture to give the sound to
  if (mine.fixing) return skipAudio(mine)
  if (mine.player) return toast('Audio is already converted.')
  const v = mine.video; const hash = mine.hash; const idx = mine.idx
  const f = S.live.get(hash)?.files?.[idx]
  if (!f) return
  if (mine.phase === 'playing') { mine.wantPlay = auto || !v.paused; mine.phase = 'start'; mine.seek = null; mine.stall = false }
  if (!v.paused) v.pause()
  const set = fx => { if (tv === mine && mine.fx?.phase !== 'off') mine.fx = fx }
  mine.fx = { phase: 'index' }; mine.noticeShown = false
  // the loader offers "play without sound" (and cancel) while converting: one way out, not two
  mine.fixing = true; mine.fixBtn.hidden = true
  mine.abort = new AbortController() // from the start: "play without sound" may come before the film's length does
  let ok = false
  try {
    if (!await hasMetadata(v, mine.abort.signal)) return
    const fx = await import('./fixaudio.js')
    yieldDockConverter() // one converter at a time: ffmpeg.wasm is shared
    const kind = MKV.test(f.path) ? 'mkv' : 'copy'
    mine.opfsName = newTemp(hash, idx) // known before the copy starts, so a cancelled one is removed
    const source = await convertSource(f, { kind, signal: mine.abort.signal, set, name: mine.opfsName, still: () => tv === mine })
    if (tv !== mine || mine.abort.signal.aborted) return
    set({ phase: 'loader' })
    const player = new fx.PcmPlayer(source, v, set)
    mine.player = player
    // the loader says so; once it had been playing, offer converting again
    player.onFail = err => {
      console.warn('fix audio', err)
      if (mine.player !== player || mine.fixing) return
      mine.player = null; mine.autoTried = true
      mine.fixBtn.textContent = 'fix audio'; mine.fixBtn.disabled = false
    }
    // false: the loader starts playback once every step is done, not the player
    await player.start(false)
    ok = !player.closed
  } catch (err) {
    if (err.name !== 'AbortError' && !/terminate/i.test(err.message || '')) console.warn('fix audio', err)
  } finally {
    mine.fixing = false
    if (!ok) { mine.player = null; set({ phase: 'failed' }) } // silent playback beats a frozen video
    if (tv === mine) {
      mine.fixBtn.hidden = false
      mine.fixBtn.textContent = ok ? 'audio fixed' : 'fix audio'
      mine.fixBtn.disabled = ok
      tickTheater(mine)
    }
  }
}

// "play without sound": stop converting and let the loader finish without it.
function skipAudio (mine) {
  mine.fx = { phase: 'off' }
  mine.autoTried = true // an explicit choice: the mid-playback watcher must not start converting again
  if (mine.fixBtn && !mine.fixing) { mine.fixBtn.hidden = false; mine.fixBtn.textContent = 'fix audio'; mine.fixBtn.disabled = false } // manual retry stays possible
  mine.abort?.abort()
  mine.player?.destroy(); mine.player = null
  if (mine.fixing) import('./fixaudio.js').then(fx => fx.cancel())
  tickTheater(mine)
}

function captureThumb (hash, idx, v) {
  if (lib.get(hash)?.files?.[idx]?.th) return // a poster or an earlier frame is already there
  try {
    const c = document.createElement('canvas'); const s = 220 / v.videoWidth
    c.width = 220; c.height = Math.round(v.videoHeight * s)
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height)
    lib.setThumb(hash, idx, c.toDataURL('image/jpeg', 0.6))
  } catch { /* best effort */ }
}

async function loadSubtitles (t, idx, v) {
  const files = t.files.map((f, i) => ({ p: f.path, l: f.length, m: lib.get(t.infoHash)?.files?.[i]?.m }))
  const pick = subtitlesFor(files, idx).filter(s => s.loadable && files[s.i].l < 2e6 && chosenNet(t.infoHash, s.i)).slice(0, 4)
  const first = pick.find(s => !s.forced) || pick[0]
  for (const s of pick) {
    const sf = t.files[s.i]
    try {
      const txt = new TextDecoder().decode(await readRange(sf, 0, sf.length - 1, 15000))
      const { cues } = parseSubtitles(txt, FILE_SUB_LIMITS)
      if (tv?.video !== v) return // another file by now
      if (!cues.length) continue
      const url = URL.createObjectURL(new Blob([toVtt(cues)], { type: 'text/vtt' }))
      // not the default once the user has picked a plugin's: a default track takes over when it arrives
      v.append(h('track', { kind: 'subtitles', src: url, label: s.lang ? subLabel(s) : sf.name.replace(/\.[^.]+$/, '').slice(-24), srclang: s.lang || 'und', default: s === first && !tv.tracks.size }))
    } catch { /* best effort */ }
  }
}

// Subtitles from plugins on this video (subtitles.js decides, this makes the elements). They stay on
// the <video> when its source is loaded again, and go with it when the file changes.
function pluginTracks (mine) {
  const modes = createModes(() => [...mine.video.textTracks])
  return createTracks({
    make: (vtt, { pid, label, lang }, ready) => {
      const url = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }))
      const el = h('track', { kind: 'subtitles', src: url, label: `${label} · ${pluginName(pid)}`, srclang: lang })
      const shown = () => {
        if (!el.parentNode) return // taken off before it had loaded
        modes.show(el.track)
        ready()
      }
      el.addEventListener('load', shown, { once: true })
      modes.adding(el.track)
      mine.video.append(el)
      el.track.mode = 'hidden' // loads the cues without drawing them over the track this one replaces
      return { el, url }
    },
    drop: ({ el, url }) => { modes.hide(el.track); el.remove(); URL.revokeObjectURL(url) }
  })
}

function disposeTheater () {
  if (!tv) return
  if (PEERS.open?.film) shutPeers()
  closePanel()
  tv.tracks.dispose()
  clearInterval(tv.watch); clearInterval(tv.tick); clearInterval(tv.alive)
  tv.loader.swarm.end()
  tv.gone.abort(); tv.abort?.abort()
  tv.player?.destroy()
  if (tv.fixing) import('./fixaudio.js').then(fx => fx.cancel())
  if (tv.opfsName) removeOpfs(tv.opfsName)
  if (tv.video) { tv.video.pause(); tv.video.removeAttribute('src'); tv.video.load() }
  tv = null
}
// A torrent view re-render replaces every row, which drops keyboard focus to the document. Remember
// which file's row should have it and put it back after each render, until the user moves on.
let wantRowFocus = null // { hash, idx }
function focusRow (idx) {
  const el = V.rows.get(idx)?.row.querySelector('.go, a[href], button')
  if (!el || !document.contains(el)) return false
  el.focus(); return true
}
for (const type of ['keydown', 'pointerdown']) addEventListener(type, () => { wantRowFocus = null }, true)

function closeTheater (navigate) {
  const had = !theater.hidden
  const v = tv?.video
  if (v && tv.saveAt && v.currentTime > 0) lib.setProgress(tv.hash, tv.idx, v.currentTime, v.duration) // to the second: while it plays it is kept each 5 s
  const idx = tv?.idx; const shown = tv?.hash
  disposeTheater()
  theater.hidden = true; theater.replaceChildren()
  lookStage()
  theater.classList.remove('fill') // a remote's fill is for this video: the next one opens with its controls
  placeAsk()
  document.body.style.overflow = ''
  S.video = null; moteSaid = null
  drawGateNote()
  updateViewing()
  untrapTheater?.(); untrapTheater = null
  if (had) {
    const back = theaterOpener; theaterOpener = null
    const alive = !!back && back !== document.body && document.contains(back)
    const to = afterTheaterFocus(alive, idx != null && V.rows.has(idx))
    if (to === 'opener') back.focus()
    else if (to === 'row') focusRow(idx)
    else view.focus()
    wantRowFocus = idx != null ? { hash: shown, idx } : null // the view re-renders after navigation and when metadata arrives
  }
  if (had && navigate && S.from) {
    // back to the catalog screen the video was started from, with focus on what started it
    wantFocusKey = S.fromKey
    const to = S.from
    if (S.fromFind && FL.back?.hash === to) FL.back.depth = null // a new entry, not a step back
    LAYERS.settled(() => { location.hash = to })
    S.from = S.fromKey = null
  } else if (had && navigate && S.cur) { if (/\/\d+$/.test(location.hash)) { const to = href.torrent(S.cur); LAYERS.settled(() => { location.hash = to }) } }
}

// a torrent's page that plays as soon as its files are known
const startsSoon = () => !!S.autoplay && S.cur === S.autoplay.hash
const KEY_ACTIONS = {
  'close-theater': () => closeTheater(true),
  'close-modal': () => $('#modal').click(),
  'close-peers': () => shutPeers(),
  'focus-search': () => { const q = $('#q'); q.focus(); q.select() },
  toggle: () => { const v = tv?.video; if (v) v.paused ? v.play().catch(() => {}) : v.pause() },
  'seek-back': () => { const v = tv?.video; if (v) v.currentTime = Math.max(0, v.currentTime - SEEK_STEP) },
  'seek-forward': () => { const v = tv?.video; if (v && isFinite(v.duration)) v.currentTime = Math.min(v.duration, v.currentTime + SEEK_STEP) },
  fullscreen: () => { const v = tv?.video; if (!v) return; if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); else v.requestFullscreen?.().catch(() => {}) },
  next: () => step(1),
  prev: () => step(-1),
  'book-toggle': () => toggleDock(),
  'book-back': () => skipBook(-30),
  'book-ahead': () => skipBook(30),
  'book-prev': () => stepChapter(-1),
  'book-next': () => stepChapter(1),
  'music-toggle': () => toggleDock(),
  'music-prev': () => stepAudio(-1),
  'music-next': () => stepAudio(1),
  'music-shuffle': () => { setShuffle(!modes().shuffle); toast('Shuffle ' + (modes().shuffle ? 'on' : 'off')) },
  'music-queue': () => showQueue(),
  'close-queue': () => shutQueue(),
  'music-repeat': () => { setRepeat(); toast('Repeat ' + modes().repeat) },
  held: () => {},
  'dock-full': () => setFull(!dock.classList.contains('full')),
  'close-remote': () => leaveRemote(),
  ...Object.fromEntries(['left', 'right', 'up', 'down', 'far-left', 'far-right', 'next', 'prev', 'ok', 'escape', 'way', 'contents', 'bookmark', 'search', 'hit-prev', 'type', 'full', 'larger', 'smaller', 'listen', 'close'].map(k => ['read-' + k, () => RD.mounted ? RD.mounted.act(k) : k === 'escape' && leaveReader()])),
  'close-search': () => closeFind(),
  // a film whose files are not known yet: it does not start, and one is back in the search that opened it
  'stop-opening': () => { S.autoplay = null; if (FL.back) history.back() },
  'leave-field': () => document.activeElement?.blur(),
  'close-menu': () => DK.menu ? closeChoice() : ROW.menu ? closeRowMenu() : closeScope()
}
addEventListener('keydown', e => {
  const t = e.target
  const action = keyAction(e, {
    menu: menuOwnsKeys(scopeOpen(), $('.scope-wrap').contains(document.activeElement)) || !!ROW.menu,
    theater: !theater.hidden,
    modal: !$('#modal').hidden,
    peers: !!PEERS.open,
    remote: remoteKeys(t),
    reader: readerKeys(),
    typing: isTypingTarget(t) && !t.closest?.('.rsl'), // the reader's line is a range: Escape and the reader's keys stay
    book: !!S.play && !!dk?.book,
    music: !!SB && !DK.menu,
    queue: !PV.panel.hidden,
    full: dock.classList.contains('full'),
    search: FL.find.open, opening: startsSoon(),
    onControl: !!t?.closest?.('button, a[href], video, summary, details')
  })
  if (!action) return
  e.preventDefault()
  KEY_ACTIONS[action]()
})

// Android's back button: the app asks here first, and goes back by itself only where nobody answers.
if (HOST) {
  addEventListener('moteback', ev => {
    const act = backStep({
      escape: keyAction({ key: 'Escape' }, { menu: scopeOpen() || !!DK.menu || !!ROW.menu, theater: !theater.hidden, modal: !$('#modal').hidden, peers: !!PEERS.open, queue: !PV.panel.hidden, full: dock.classList.contains('full'), search: FL.find.open, opening: startsSoon(), remote: RM.at.open() && 'in', reader: readerKeys() }),
      depth: NAV.depth
    })
    if (!act) return
    ev.preventDefault()
    if (act === 'back') history.back(); else KEY_ACTIONS[act]()
  })
}

/* ---- a book is one recording, whatever files it came in (books.js) ---- */

// The book a file belongs to, as it plays: the recording holding the file, and where in it that is.
function bookAt (hash, idx) {
  const hit = localCat().byRef.get(key(hash, idx))
  if (hit?.kind !== 'book') return null
  const { chapters, marks } = versionFor(hit.item, { h: hash, i: idx })
  const at = chapters.findIndex(c => c.ref.h === hash && c.ref.i === idx)
  return at < 0 ? null : { b: hit.item, chapters, marks, at }
}
const isPlaying = ref => !!S.play && S.play.hash === ref.h && S.play.idx === ref.i
const inDock = b => !!S.play && dk?.book?.b.id === b.id
const nowSec = () => Math.floor(Date.now() / 1000)

const sleeper = createSleep()
const wayBack = createWayBack()
const heardBack = createHeardBack({ pref: () => lib.pref('back'), setPref: v => lib.setPref('back', v), now: nowSec })
const backHere = () => !!S.play && !!dk?.book && recordingKey(dk.book) === heardBack.key // it is about the book in the dock
let pausedAt = 0 // when the dock's book was paused (ms); 0 once the listener chose a place themselves
let heardAt = 0 // the last tick of listening (ms)

// Something else is asked for: what was switched to and never heard is forgotten.
function forgetSwitch (hash, idx) { const b = bookAt(hash, idx); if (!b || recordingKey(b) !== heardBack.key) heardBack.clear() }

// Play a book from where the listener was, a little before it after a while away (or from its start).
function playBook (b, { fromStart = false } = {}) {
  if (!fromStart && inDock(b)) return resumeDock()
  if (fromStart && inDock(b)) return moveBook(0, 0, { hold: false })
  const { at, t } = fromStart ? { at: 0, t: 0 } : resumePlace(b.chapters)
  const awake = !fromStart && awakeAt(b)
  playBookAt(b.chapters, at, t)
  // the timer stopped it on another visit: the way back is still offered
  if (awake) S.wayBack = { id: b.id, time: awake }
}
// t seconds into file `at`. hold: moving through a paused book leaves it paused. alone: the file before it came to its end.
function playBookAt (chapters, at, t, { hold = false, alone = false, switched = false } = {}) {
  const { ref } = chapters[at]
  if (!switched) heardBack.plays(recordingKey({ chapters }), bookTime(chapters, at, t), lastHeard(bookAt(ref.h, ref.i)?.chapters ?? chapters), backHere())
  if (!alone) started(ref.h, ref.i)
  adoptRemote(ref.h) // before its place is kept: the library has nowhere to keep it otherwise
  const k = key(ref.h, ref.i)
  if (isPlaying(ref) && audio.readyState && !audio.error) {
    audio.currentTime = Math.min(t, Math.max(0, audio.duration - 1))
    if (!hold) playElement()
    return
  }
  S.exact.set(k, t)
  // the place is kept now, not when the file has loaded: the page may be closed before that. Not after a switch from reading: the
  // place that was heard stays until this one is
  if (!switched) { lib.setProgress(ref.h, ref.i, Math.max(1, t), 0); heardBack.saved(); lib.flush() }
  S.going = k // until it is there, the file being left keeps no place of its own (goingWithin)
  if (hold) S.hold.add(k); else S.hold.delete(k)
  openFile(ref.h, ref.i)
}
// Seconds into the file: while it loads, the place it will start at.
const playhead = () => audio.readyState ? audio.currentTime : S.play?.from || 0
const bookNow = () => dk?.book ? bookTime(dk.book.chapters, dk.book.at, playhead()) : null
// The listener goes somewhere in the book in the dock: a big jump can be taken back.
function moveBook (at, t, { hold = !dockOn(), quiet = false, switched = false } = {}) {
  const { chapters, marks } = dk.book
  const to = bookTime(chapters, at, t)
  if (!quiet) wayBack.jump(bookNow(), to)
  pausedAt = 0
  sleeper.touch({ time: to, chapter: markAt(marks, at, t) })
  playBookAt(chapters, at, t, { hold, switched })
  drawTime()
}
function seekBook (time) { const { at, t } = placeAt(dk.book.chapters, time); moveBook(at, t) }
function skipBook (d) {
  const now = bookNow()
  if (now != null) seekBook(now + d)
  else if (audio.readyState) audio.currentTime = Math.max(0, audio.currentTime + d)
}
// To the next chapter; back to the start of this one, or the one before within its first seconds.
function stepChapter (d) {
  const { marks, at } = dk.book
  if (marks.length < 2) return
  const t = playhead(); const n = markAt(marks, at, t); const m = marks[n]
  const to = marks[d > 0 ? n + 1 : n > 0 && m.at === at && t - m.t < 5 ? n - 1 : n]
  if (to) moveBook(to.at, to.t)
}
// Play while a song that was paused on its way is not there yet. -> was there one?
function playComing () {
  if (!DO.letCome(S)) return false
  restedAt = 0
  renderDock()
  updateViewing()
  return true
}
// Play after a pause. Another device may have gone on meanwhile: then its place counts, not this page's.
function resumeDock () {
  if (playComing()) return
  if (SB && onItsWay()) return // a headset's play, say: what stopped for a song on its way does not start under it
  if (!dk?.book || dockOn()) return void playElement()
  const book = bookAt(S.play.hash, S.play.idx) || dk.book
  const here = { at: dk.book.at, t: playhead() }
  const moved = newerPlace(book.chapters, here, S.play.kept || 0)
  const back = moved || backFrom(book.chapters, here, pausedAt ? rewindFor((Date.now() - pausedAt) / 1000) : 0)
  pausedAt = 0
  sleeper.touch({ time: bookNow(), chapter: dk.mark })
  if (moved) {
    const from = bookNow(); const to = bookTime(book.chapters, moved.at, moved.t)
    if (backHere()) heardBack.take()
    wayBack.jump(from, to)
    toast(`Moved to ${to == null ? 'the newer place' : fmtTime(to)}, heard on another device.`)
  }
  if (back.at === here.at && back.t === here.t) playElement(); else playBookAt(book.chapters, back.at, back.t, { switched: heardBack.pending && !moved }) // a little back is no listening either
}
const toggleDock = () => { if (playComing()) return; if (S.kept) playKept(); else if (dockOn()) pauseAudio(); else resumeDock() }
// On the way to another file of the same book. A different book still connecting does not stop this one's saves.
const goingWithin = () => !!S.going && localCat().byRef.get(S.going)?.item?.id === dk.book.b.id
// Where the listener is, kept at once when it matters (a pause, a jump, the page going away) and every
// few seconds in between. A place that did not change is not kept again: its new stamp would pass a
// page left paused for a day off as newer than what was heard since on another device.
function savePlace () {
  if (!S.play || !dk?.book || !audio.readyState || audio.ended || S.play.from != null || goingWithin() || (heardBack.pending && backHere())) return
  audioSaved = Date.now()
  if (Math.abs(audio.currentTime - (S.play.place ?? -9)) < 0.5) return
  S.play.place = audio.currentTime; S.play.kept = nowSec()
  lib.setProgress(S.play.hash, S.play.idx, Math.max(1, audio.currentTime), audio.duration, { tail: chapterTail(dk.book.at, dk.book.chapters.length) })
  if (backHere()) heardBack.saved()
}

/* the sleep timer (listening.js) */

// Where the listener was surely awake, when the timer stopped a book: kept until they went back or on.
const awakeAt = b => { const [, id, t] = /^(.*)\|(\d+)$/.exec(lib.pref('awake') || '') || []; return id === b.id ? +t : null }
function forgetAwake (b = dk.book.b) { wayBack.clear(); if (awakeAt(b) != null) lib.setPref('awake', null) } // another book keeps its own
// Paused, and heard on elsewhere meanwhile: what was offered here is out of date. -> is it?
function backIsOld () {
  const now = backHere() && !dockOn() && bookAt(S.play.hash, S.play.idx)
  return !!now && heardBack.newer(lastHeard(now.chapters), heardTo(now.b))
}
function goBack () {
  if (wayBack.time == null && backIsOld()) {
    const { chapters } = bookAt(S.play.hash, S.play.idx)
    const moved = newerPlace(chapters, { at: dk.book.at, t: playhead() }, S.play.kept || 0)
    heardBack.take()
    if (!moved) return drawTime()
    toast(`Moved to ${fmtTime(bookTime(chapters, moved.at, moved.t))}, heard on another device.`)
    return moveBook(moved.at, moved.t, { quiet: true })
  }
  const first = wayBack.time == null && backHere() ? heardBack.take() : null
  if (first?.done) {
    const { chapters } = dk.book
    stopAudio()
    setWatchedAll(chapters.map(x => x.ref), true)
    toast('Marked as finished')
    return refreshSection(true)
  }
  const time = first ? first.T : wayBack.time
  forgetAwake()
  if (time == null) return
  const { at, t } = placeAt(dk.book.chapters, time)
  moveBook(at, t, { quiet: true })
}
function setSleep (choice) {
  decks.level = 1
  if (choice) lib.setPref('sleep', String(choice))
  sleeper.set(choice, { time: bookNow() || 0, chapter: dk.mark })
  drawTime()
}
function sleepMenu () {
  const last = String(sleeper.choice || lib.pref('sleep') || 30)
  const pick = (choice, words) => h('button', { class: 'btn sec', type: 'button', 'aria-pressed': String(sleeper.choice === choice), data: String(choice) === last ? { last: '' } : null, onclick: () => { close(); if (S.play && dk?.book) setSleep(choice) } }, words)
  const close = modal(h('h2', {}, 'sleep timer'), h('div', { class: 'picks' },
    SLEEP_CHOICES.map(n => pick(n, n + ' min')), dk.book.marks.length > 1 && pick('chapter', 'end of chapter'), sleeper.choice ? pick(0, 'off') : null))
  $('#modal [data-last]')?.focus()
}
// Once per timeupdate, while a book is heard.
function tickBook () {
  const t = Date.now()
  const heard = heardAt ? Math.min(5, (t - heardAt) / 1000) : 0
  heardAt = t
  if (wayBack.tick(heard)) forgetAwake()
  if (backHere() && !convHeld() && heardBack.heard(heard, bookNow())) savePlace()
  const { chapters, marks } = dk.book
  const left = markLeft(marks, dk.mark, chapters, bookNow())
  const r = sleeper.tick({ chapter: dk.mark, chapterLeft: left == null ? Infinity : left / (audio.playbackRate || 1) })
  if (!r) return
  decks.level = r.gain
  if (!r.stop) return
  const now = bookNow()
  audio.pause()
  decks.level = 1
  if (now != null && r.time != null && now - r.time > 60) { wayBack.keep(r.time); lib.setPref('awake', dk.book.b.id + '|' + Math.floor(r.time)) }
  drawTime()
}

/* the chapters of a recording: v is a version or the dock's book, with its chapters and marks */

function markRow (b, v, n, cur, onclick) {
  const m = v.marks[n]
  const state = n < cur ? 'heard' : n === cur ? 'here' : ''
  return h('div', { class: 'row trk', data: { book: b.id, mark: n } },
    h('span', { class: 'num' }, n + 1),
    h('div', { class: 'rmain' },
      h('button', { class: 'rt', type: 'button', data: { k: 'c:' + n }, onclick: onclick || (() => playMark(b, v, m)) }, m.title),
      state && h('div', { class: 'rs' }, h('span', {}, state))),
    h('time', { class: 'dur' }, m.time == null ? '' : fmtTime(m.time)))
}
const playMark = (b, v, m) => dk?.book && v.chapters.some(c => isPlaying(c.ref)) ? moveBook(m.at, m.t, { hold: false }) : playBookAt(v.chapters, m.at, m.t)
function chapterMenu () {
  const { b, marks } = dk.book
  const close = modal(h('h2', {}, 'chapters'), h('div', { class: 'list' }, marks.map((m, n) => markRow(b, dk.book, n, dk.mark, () => { close(); if (S.play && dk?.book) moveBook(m.at, m.t, { hold: false }) }))))
  const here = $('#modal').querySelectorAll('.rt')[dk.mark]
  here?.focus(); here?.scrollIntoView({ block: 'center' })
}

/* a finished book: the dock says so and leads on, when its series does */
function bookOver () {
  const { b } = dk.book
  forgetAwake(); if (backHere()) heardBack.take()
  const done = find(localCat(), 'book', b.id) || b
  const next = nextInSeries(localCat().books, done)
  stopAudio()
  if (!next) return
  S.over = { b: done, next }
  renderDock()
}
function drawOver () {
  const { b, next } = S.over
  const close = () => { S.over = null; renderDock() }
  fillDock(
    h('div', { class: 'ficon audio', ...artProps(b.th, b.id) }, !b.th && icon('audio')),
    h('div', { class: 'info' }, h('div', { class: 'tt' }, h('a', { href: href.book(b.id) }, b.title)), h('div', { class: 'ar' }, 'finished')),
    h('div', { class: 'ctl' },
      h('button', { class: 'btn sec nextbook', type: 'button', onclick: () => { S.over = null; playBook(find(localCat(), 'book', next.id) || next) } }, icon('play'), h('span', {}, `next: ${next.title} · book ${next.seriesIndex}`)),
      ib('close', 'Close', close)))
  dock.classList.remove('book')
  dock.hidden = false
  document.body.classList.add('has-dock')
}

/* ---- audio dock ---- */
// Two elements at most (decks.js). `audio` is the one that plays, changed only in playAudio and only with its new song;
// listen with hear(), which hears whichever plays.
const decks = createDecks(() => { const a = new Audio(); a.preload = 'auto'; a.crossOrigin = 'anonymous'; return a })
let audio = decks.now
const hear = decks.hear
const DEVICE = deviceOf(detectPlatform({ ua: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints }), navigator.maxTouchPoints)
const dock = $('#dock')
let dk = null

/* what the dock waits for (stages.js dockState), and the dock as a full-screen player */
// Built once and moved into every dock drawn, so a redraw never restarts the spinner or the live region.
const DS = { waiting: false, recv: -1, recvAt: 0, busy: false, said: '', ownFs: false, opener: null }
DS.lab = h('span', { class: 'dl' }); DS.det = h('span', { class: 'dd' })
DS.again = h('button', { class: 'link dagain', type: 'button', hidden: true, onclick: () => tryAgain() }, 'try again')
DS.box = h('div', { class: 'dstate' }, h('span', { class: 'dspin', 'aria-hidden': 'true' }), DS.lab, DS.det, DS.again)
DS.live = h('span', { class: 'sr', role: 'status', 'aria-live': 'polite' })
DS.peersIcon = peersIcon()
DS.peers = makePeersBtn(() => togglePeers(DS.peers, false))
// a volume below full, from a remote: the page has no other way to undo it
DS.vol = h('button', { class: 'volb', type: 'button', hidden: true, title: 'Back to full volume', onclick: () => { decks.rise(1) } })
decks.volumed(() => {
  const words = volumeWords(decks)
  if (words) { setText(DS.vol, words); DS.vol.setAttribute('aria-label', words + ', back to full') }
  else if (document.activeElement === DS.vol) quietly(() => dock.querySelector('.ctl > .go')?.focus({ preventScroll: true }))
  DS.vol.hidden = !words
  padSoon()
})
DS.full = ib('expand', 'Full screen', () => setFull(!dock.classList.contains('full')), { cls: 'fullb', tip: 'Full screen (f)' })

/* the playing view: the dock's full screen for music (playing.js). Its parts stay for the whole visit, so a new song neither
   takes the focus nor clears the stage; the dock's own parts are its foot */
const PV = { on: false, rest: false, guard: false, quiet: false, input: 0, timer: 0, at: '', song: '', cover: null, img: null }
PV.src = h('p', { class: 'pvsrc', dir: 'auto' })
const pickButton = ({ id, text, label, from }) => h('button', { type: 'button', 'aria-pressed': 'false', 'aria-label': label, title: from ? 'From the plugin ' + from : null, data: { pic: id }, onclick: () => choosePicture(id) }, text)
PV.picks = pictureWords([{ id: COVER, name: 'cover' }, ...VISUALS]).map(pickButton)
PV.vis = h('div', { class: 'pvvis', role: 'group', 'aria-label': 'Picture' }, PV.picks)
PV.vis.addEventListener('scroll', markPicEdges, { passive: true })
// the scrollbar is hidden, and a mouse has no other way sideways
PV.vis.addEventListener('wheel', ev => { const d = sidewaysWheel(ev, PV.vis); if (d) { ev.preventDefault(); PV.vis.scrollLeft += d } })
PV.vis.addEventListener('focusin', ev => { if (ev.target.matches('button:focus-visible')) revealPic(ev.target, 'instant') })
new ResizeObserver(markPicEdges).observe(PV.vis)
PV.q = ib('queue', 'Queue', () => showQueue(), { 'aria-expanded': 'false' })
PV.head = h('div', { class: 'pvhead' }, h('h2', { class: 'sr' }, 'Now playing'), PV.vis, PV.q, ib('collapse', 'Leave full screen', () => setFull(false), { tip: 'Leave full screen (f)' }))
PV.full = h('canvas', { hidden: true }) // the embedded cover in full, over the small one
PV.pic = h('div', { class: 'pvcover', hidden: true }, PV.full)
PV.words = { artist: h('div', { class: 'pvw artist', dir: 'auto' }), title: h('div', { class: 'pvw title', dir: 'auto' }), album: h('div', { class: 'pvw album', dir: 'auto' }) }
PV.line = h('p', { class: 'pvline', dir: 'auto' })
PV.stage = h('div', { class: 'pvstage', 'aria-hidden': 'true' }, PV.pic, Object.values(PV.words), PV.line)
PV.panel = h('aside', { class: 'pvqueue', 'aria-label': 'Queue', tabindex: '-1', hidden: true })
PV.menu = ib('more', 'More', () => ROW.menu?.btn === PV.menu ? closeRowMenu() : playingMenu(), { 'aria-haspopup': 'menu', 'aria-expanded': 'false' })
PV.more = h('div', { class: 'pvmore' }, PV.menu)
const PV_PARTS = [PV.head, PV.stage, PV.panel, PV.src, PV.more]
for (const el of PV_PARTS) el.classList.add('pvpart')
dock.append(...PV_PARTS)
function fillDock (...kids) {
  for (const el of [...dock.children]) if (!PV_PARTS.includes(el)) el.remove()
  PV.src.before(...kids)
}

// The file asked for is the one in the dock, or another file of the book in it.
function sameRecording (o) {
  if (!S.play) return false
  if (S.play.hash === o.hash && S.play.idx === o.idx) return true
  const a = bookAt(S.play.hash, S.play.idx)
  return !!a && a.b.id === bookAt(o.hash, o.idx)?.b.id
}
// Audio asked for: the dock shows it at once and says what it waits for, instead of nothing until the
// torrent has connected. Something else in the dock stops where it is (its place is kept).
function startOpening (hash, idx, order = orderOf(hash, idx)) {
  if (S.play && !sameRecording({ hash, idx })) {
    savePlace(); lib.flush()
    if (!fader.own) fader.leave(!!order)
    sleeper.set(0); wayBack.clear(); forgetSwitch(hash, idx); decks.level = 1
    dk = null // the paused dock's handlers must not act on the book coming in
  }
  S.over = null
  DO.asked(S, { hash, idx, at: Date.now(), order })
  DS.recv = -1
  const o = S.opening
  renderDock()
  gc(true)
  return o
}
function cancelOpening () { DO.failed(S, true); dropNext(); renderDock(); gc(true) }
function drawOpening () {
  const { hash, idx } = S.opening
  const e = lib.get(hash); const f = e?.files?.[idx]
  const book = bookAt(hash, idx)
  const cover = dockPicture({ book: book?.b, file: f, hit: localCat().byRef.get(key(hash, idx)), entry: e })
  const title = book ? book.b.title : f?.m.title || f?.p.split('/').pop() || e?.n || ''
  if (S.opening.order) songButtons().cover = cover; else SB = null
  if (SB) { mediaKey('previoustrack', () => stepAudio(-1)); mediaKey('nexttrack', () => stepAudio(1)) } // a song that never comes is left with them, too
  fillDock(
    h('div', { class: 'ficon audio', ...artProps(cover, hash) }, !cover && icon('audio')),
    h('div', { class: 'info' }, h('div', { class: 'tt' }, SB?.eq, SB?.mark, book ? h('a', { href: href.book(book.b.id) }, title) : title),
      h('div', { class: 'dsub' }, DS.box, DS.peers), h('div', { class: 'lline ind', 'aria-hidden': 'true' }, h('i'))),
    h('div', { class: 'ctl' }, SB?.shuffle, SB?.prev, S.opening.held ? ib('play', 'Play when it is there', playComing, { cls: 'go' }) : ib('play', 'Loading', null, { cls: 'go', disabled: true }), SB?.fwd, SB?.repeat, SB && h('i', { class: 'brk' }), SB?.queue, DS.full, ib('close', 'Stop', cancelOpening)), DS.live)
  dock.classList.toggle('book', !!book)
  dock.hidden = false
  document.body.classList.add('has-dock')
  drawState()
}
// The facts dockState() needs, for the file asked for or the one in the element.
function dockFacts () {
  const o = S.opening
  const ref = o ? { h: o.hash, i: o.idx } : S.play ? { h: S.play.hash, i: S.play.idx } : null
  if (!ref) return {}
  const now = Date.now()
  const t = S.live.get(ref.h)
  const f = t?.ready ? t.files[ref.i] : null
  const fs = engine.mode === 'bridge' ? fileCache(ref.h, ref.i) : null
  const sv = liveOf(ref.h)?.serving?.[ref.i]
  const received = f?.downloaded || 0
  if (received !== DS.recv) { DS.recv = received; DS.recvAt = now }
  const m = !o ? mediaFacts(audio) : null
  return {
    opening: !!o,
    held: !!o?.held,
    ...peersFor(ref.h, t?.numPeers || 0),
    metadata: !!t?.ready,
    waited: (now - (o?.at || t?.__t0 || now)) / 1000,
    mode: engine.mode === 'bridge' ? 'bridge' : 'webrtc',
    offline: !navigator.onLine,
    loaded: audio.hasAttribute('src'),
    paused: audio.paused,
    ready: audio.readyState >= 3,
    waiting: DS.waiting,
    seeking: audio.seeking,
    speed: t?.downloadSpeed || 0,
    idle: DS.busy ? (now - DS.recvAt) / 1000 : 0,
    local: fs?.ready ? (fs.state === 'kept' ? 'kept' : 'cache') : null,
    source: sv ? (sv.waiting ? 'waiting' : sv.source) : null,
    closed: gateClosed(),
    unreached: noTrackers(ref.h),
    ahead: m ? m.ahead : null,
    convert: dc && !o ? { ...dc.fx, want: convWant() } : null,
    net: waitFacts(o, ref, now)
  }
}
// while it waits, and while it stands still for want of data
function waitFacts (o, ref, now) {
  if (o || !S.play || !netSong(ref.h)) return null
  if (S.play.wait) return songWait(ref.h, ref.i)
  return !audio.paused && !dc && (DS.waiting || audio.readyState < 3) ? songWait(ref.h, ref.i, (now - DS.recvAt) / 1000) : null
}
// The three small bars before the title and in the song's row move while it sounds. They say that it plays, not what is heard.
function drawSounds () { document.body.classList.toggle('sounding', !!SB && dockOn() && !onItsWay() && !DS.busy) }
function drawState () {
  dockPeers()
  if (dock.hidden || (!S.play && !S.opening)) return
  const facts = dockFacts()
  const r = dockState(facts)
  DS.again.hidden = !facts.net?.retry
  if (r.busy && !DS.busy) DS.recvAt = Date.now() // a stall is counted from when the wait began
  const turned = r.busy !== DS.busy
  DS.busy = r.busy
  drawSounds()
  if (turned) restSoon() // a stall brings the rows back: they say what it waits for
  dock.classList.toggle('busy', r.busy)
  DS.box.classList.toggle('warn', r.warn)
  setText(DS.lab, r.label); setText(DS.det, r.detail)
  const say = r.busy || r.warn ? r.announce : ''
  if (say !== DS.said) { DS.said = say; DS.live.textContent = say }
}
setInterval(drawState, 500)
hear('waiting', () => { DS.waiting = true; drawState() })
for (const ev of ['playing', 'pause', 'emptied']) hear(ev, () => { DS.waiting = false; drawState() })
for (const ev of ['loadstart', 'canplay', 'seeking', 'seeked', 'stalled']) hear(ev, drawState)

// The dock over the whole window: a big cover and big controls, across the room or on a phone at night.
// The whole document goes full screen, not the dock, so dialogs (chapters, sleep timer) still show above it.
function setFull (on) {
  on = !!on && !dock.hidden
  if (on === dock.classList.contains('full')) return
  if (!PEERS.open?.film) shutPeers() // it stands elsewhere there
  dock.classList.toggle('full', on)
  document.body.classList.toggle('dock-full', on)
  const label = on ? 'Leave full screen' : 'Full screen'
  DS.full.replaceChildren(icon(on ? 'collapse' : 'expand'))
  DS.full.setAttribute('aria-label', label); DS.full.title = label + ' (f)'
  if (on) { DS.opener = document.activeElement; LAYERS.open(leaveView) }
  dressFull()
  if (!on) LAYERS.shut(leaveView, [shutModal]) // a dialog may be about something else
  drawTie()
  if (on) {
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      DS.ownFs = true
      document.documentElement.requestFullscreen().catch(() => { DS.ownFs = false }) // the view works without it (iOS)
    }
    // the player itself takes focus, not a button in it: a focused button would take Space for itself
    dock.tabIndex = -1
    dock.focus()
    DS.untrap = trapFocus(dock)
  } else {
    if (DS.ownFs && document.fullscreenElement) document.exitFullscreen().catch(() => {})
    DS.ownFs = false
    DS.untrap?.(); DS.untrap = null
    dock.removeAttribute('tabindex')
    if (DS.opener && DS.opener !== document.body && document.contains(DS.opener) && !dock.contains(DS.opener)) DS.opener.focus()
    DS.opener = null
  }
}
// Escape or the browser's own way out of full screen also leaves the full-screen player
// (that press closes what Escape would: the queue first, and the playing view stays)
document.addEventListener('fullscreenchange', () => {
  if (document.fullscreenElement || !DS.ownFs) return
  DS.ownFs = false
  if (PV.on) KEY_ACTIONS[closes({ menu: !!ROW.menu, modal: !$('#modal').hidden, peers: !!PEERS.open, queue: !PV.panel.hidden, full: true })]()
  else setFull(false)
})
const leaveView = () => setFull(false)
function dressFull () {
  const on = dock.classList.contains('full') && !!SB
  if (on !== PV.on) {
    PV.on = on
    dock.classList.toggle('pv', on)
    if (on) { PV.input = Date.now(); takeScenes() } else {
      shutQueue(false)
      if (ROW.menu?.btn === PV.menu) closeRowMenu(false)
      wakeView(); clearTimeout(PV.timer)
      if (!FC.done) freeFull() // what is read already stays, for when the view opens again with the same song
      PV.guard = false
    }
  }
  if (on) drawView(); else dressStage()
  if (!on && FC.ask && !(S.play && !onItsWay() && key(S.play.hash, S.play.idx) === PV.song)) freeFull()
}
function drawView () {
  const now = songNow()
  if (!now && S.play && PV.song === key(S.play.hash, S.play.idx)) return // removed from the library while it plays: what is shown stays
  const e = now && lib.get(now.h)
  const v = playingModel({ file: e?.files?.[now.i], name: e?.n, source: now ? sourceName(now.order) : '' }) || { source: '', title: '', artist: '', album: '', line: '' } // its torrent is gone
  setText(PV.src, v.source && 'playing from ' + isolate(v.source)); setText(PV.line, v.line)
  for (const k in PV.words) setText(PV.words[k], v[k])
  const song = now ? key(now.h, now.i) : ''
  if (song !== PV.song && ROW.menu?.btn === PV.menu) closeRowMenu() // it was the other song's
  if (song !== PV.song) freeFull()
  PV.song = song
  const cover = v.title ? SB.cover || null : null
  VZ.now = { key: song, title: v.title, artist: v.artist, album: v.album }
  if (cover !== PV.cover) viewCover(cover)
  fitView()
  dressStage()
  restSoon()
}
// The picture before stays until this one is read.
async function viewCover (k) {
  freeFull()
  PV.cover = k
  const url = !k ? null : k.startsWith('data:') ? k : await lib.thumb(k)
  let img = null
  if (url?.startsWith('data:')) {
    img = new Image(); img.src = url
    await img.decode().catch(() => { img = null })
  }
  if (PV.cover !== k) return
  PV.img = img
  PV.pic.style.backgroundImage = img ? `url(${url})` : ''
  fitStage()
  takeArt()
}
/* the embedded cover in full, for the song the view shows: read again as the tag reader reads it, with its caps for one file,
   once the song has loaded. One at a time, in memory only, until the song changes (fullcover.js) */
// ask: { gone } of the song shown, kept when it is done, so it is asked once; done: it was answered; after: when it may be tried again
const FC = { ask: null, done: false, after: 0, run: Promise.resolve() }
function freeFull () {
  FC.after = 0
  if (!FC.ask) return
  FC.ask.gone.abort(); FC.ask = null; FC.done = false
  PV.full.hidden = true
  PV.full.getContext('bitmaprenderer')?.transferFromImageBitmap(null)
}
function wantFull () {
  if (!wantsFull({
    asked: !!FC.ask,
    shown: PV.on && !!PV.img && !document.hidden,
    may: peekOn(),
    wait: onItsWay() || !!S.kept || DS.busy,
    connection: navigator.connection,
    at: audio.currentTime,
    after: FC.after,
    now: Date.now(),
    hold: backgroundHold
  })) return
  const now = songNow()
  const file = now && key(now.h, now.i) === PV.song && S.live.get(now.h)?.files?.[now.i]
  if (!file) return
  const ask = FC.ask = { gone: new AbortController() }
  FC.run = FC.run.then(() => readFull(ask, file)).catch(err => {
    // a stream began meanwhile: once more later. Anything else: the small one stays
    if (FC.ask === ask && (err?.status === 503 || err instanceof ShortRead)) { FC.ask = null; FC.after = Date.now() + RETRY }
  }).then(() => { if (FC.ask === ask) FC.done = true })
}
async function readFull (ask, file) {
  const { signal } = ask.gone
  if (signal.aborted) return
  const raw = async (start, want) => {
    const b = await readRange(file, start, start + want - 1, LIMITS.readMs, signal, true)
    if (b.length < want) throw new ShortRead(want, b.length)
    return b
  }
  const r = await readTags(file, { read: metered(raw, { length: file.length }, { meter: meter(LIMITS.fileBytes, 'file') }) })
  if (signal.aborted || !r?.picture || !PV.img) return
  const bytes = new Uint8Array(await r.picture.arrayBuffer())
  const plan = fullPlan(bytes, Math.min(PV.img.naturalWidth, PV.img.naturalHeight))
  if (!plan) return
  const bmp = await createImageBitmap(new Blob([bytes], { type: plan.type }), { resizeWidth: plan.width, resizeQuality: 'high' })
  if (signal.aborted || !PV.img || !samePicture(tiny(PV.img), tiny(bmp))) return bmp.close()
  Object.assign(PV.full, { width: bmp.width, height: bmp.height }) // its shape: a canvas is 300 x 150 until it is told, and would stretch the picture
  PV.full.getContext('bitmaprenderer').transferFromImageBitmap(bmp)
  PV.full.hidden = false // in the small one's box: nothing moves
  takeArt()
}
function tiny (picture, side = ALIKE) {
  const c = document.createElement('canvas'); c.width = c.height = side
  const x = c.getContext('2d', { willReadFrequently: true })
  x.imageSmoothingQuality = 'high'
  x.drawImage(picture, 0, 0, side, side)
  return x.getImageData(0, 0, side, side).data
}
hear('timeupdate', wantFull)

/* a picture that moves with the music, in the cover's place (visuals.js). While the cover is chosen there is no canvas, no
   drawing and no listening. Only what is on the stage is drawn: not in a hidden page, behind the queue or under the theater */
// now: the song's words; art: its cover as a bitmap, no larger than the window, turn: which one was asked for last, from: what it was made of; pal: its colours;
// off: the pictures given up; told: those the user heard of; extra: the pictures of plugins, key: of which plugins, asked: which reading of them is the latest; conv: the converter listened to; at: the name last brought into sight
const VZ = { stage: null, tap: null, now: {}, art: null, from: null, pal: null, off: createGivenUp(), told: new Set(), conv: null, turn: 0, extra: [], key: '', asked: 0, at: null }
const CONTRAST = matchMedia('(prefers-contrast: more)')
const hearOn = () => lib.pref('hear') !== 0
const pictures = () => [...VISUALS, ...VZ.extra]
const pictureNow = () => pictureOf(lib.pref('picture'), { list: pictures(), off: VZ.off.has(lib.pref('picture'), PV.song) ? lib.pref('picture') : null })
const stageOn = () => PV.on && pictureNow() !== COVER
const outOfSight = () => document.hidden || away // in the app the page does not count as hidden while something plays
const stageSeen = () => stageOn() && theater.hidden && PV.stage.clientWidth > 0
function choosePicture (id) {
  VZ.off.again(id)
  VZ.stage?.show(COVER) // one that was given up is tried again
  lib.setPref('picture', id === COVER ? null : id)
  dressStage()
}
// All of this runs while the dock is drawn: an error here may cost the picture, never the song.
function picturing (fn) {
  try { fn() } catch (e) {
    console.warn('picture off:', e)
    VZ.off.add(lib.pref('picture'), PV.song)
    VZ.stage?.stop()
    markPicture(COVER)
  }
}
function markPicture (id) {
  for (const b of PV.picks) b.setAttribute('aria-pressed', String(b.dataset.pic === id))
  PV.stage.classList.toggle('drawn', id !== COVER)
  showChosen(id)
}
// On a narrow screen the row of names runs off the edge: the chosen one comes into sight when the view opens and when it
// changes, and else stays where a swipe put it.
function showChosen (id) {
  if (!PV.on) { VZ.at = null; return }
  if (id === VZ.at || !PV.vis.clientWidth) return
  revealPic(PV.picks.find(b => b.dataset.pic === id), VZ.at && !calm() ? 'smooth' : 'instant')
  VZ.at = id
}
const dressStage = () => picturing(layStage)
function layStage () {
  const id = pictureNow()
  markPicture(id)
  if (!stageOn()) {
    makeArt()
    if (!VZ.stage) return
    VZ.stage.show(COVER); VZ.stage.free()
    hearStage() // told that nothing is shown: it closes in a moment, as the view may open again
    if (id === COVER) VZ.tap.close()
    return
  }
  if (!VZ.stage) makeStage()
  makeArt()
  hearStage()
  VZ.stage.show(id)
}
// The pictures of plugins (visual-def.js), read once the view is open. A plugin that went takes its own along at once; the
// choice stays, for when it is back, and until then there is the cover.
async function takeScenes () {
  const have = PL.host ? PL.contrib.visuals : []
  const kept = VZ.extra.filter(v => have.some(p => p.pid === v.pid && p.sha === v.sha))
  if (kept.length !== VZ.extra.length) putScenes(kept)
  const key = JSON.stringify([have, PL.host?.held()])
  if (!PV.on || key === VZ.key) return
  const turn = ++VZ.asked; let whole = true // one that could not be read is asked again the next time
  const read = pid => PL.host.visuals(pid).catch(e => { console.warn('pictures not read:', pid, e); whole = false; return [] })
  const found = await Promise.all(have.map(async ({ pid, name, sha }) => (await read(pid)).map(def => ({ id: pid + '/' + def.id, name: def.name, from: name, pid, sha, draw: sceneDraw(def) }))))
  if (turn !== VZ.asked) return
  VZ.key = whole ? key : ''
  putScenes(found.flat())
}
const PIC_FADE = 56 // px, style.css .pvvis.more-*
function markPicEdges () {
  const e = scrollEdges(PV.vis)
  PV.vis.classList.toggle('more-l', e.left); PV.vis.classList.toggle('more-r', e.right)
}
function revealPic (button, behavior) {
  const d = revealBy(button?.getBoundingClientRect(), PV.vis.getBoundingClientRect(), PIC_FADE)
  if (d) PV.vis.scrollBy({ left: d, behavior })
}
function putScenes (list) {
  if (!list.length && !VZ.extra.length) return
  VZ.extra = list
  const at = document.activeElement?.dataset.pic
  for (const b of PV.picks.splice(1 + VISUALS.length)) b.remove()
  const more = pictureWords(list).map(pickButton)
  PV.picks.push(...more); PV.vis.append(...more)
  markPicEdges()
  if (at && PV.on && document.activeElement === document.body) (PV.picks.find(b => b.dataset.pic === at) || PV.picks[0]).focus()
  dressStage()
}
function makeStage () {
  const canvas = h('canvas', { class: 'pvdraw' })
  PV.stage.prepend(canvas)
  VZ.tap = createTap({ el: audio, converter: () => dc?.player || null, AudioContext: window.AudioContext })
  VZ.stage = createStage({
    canvas,
    visuals: pictures,
    song: () => ({ ...VZ.now, art: VZ.art, pal: VZ.pal }),
    state: () => ({ shown: stageSeen() && !outOfSight(), playing: dockOn(), at: audio.currentTime, dur: audio.duration }),
    read: () => { if ((dc?.player || null) !== VZ.conv) hearStage(); return VZ.tap.read() },
    still: calm,
    strong: () => CONTRAST.matches || FORCED.matches,
    failed: (id, slow) => {
      const v = pictures().find(p => p.id === id) || { name: id }
      VZ.off.add(id, PV.song, { late: slow, plugin: !!v.from })
      if (!VZ.told.has(id)) { VZ.told.add(id); toast(givenUpLine(v, slow)) }
      dressStage()
    },
    frame: fn => requestAnimationFrame(fn),
    cancel: n => cancelAnimationFrame(n),
    now: () => performance.now(),
    ratio: () => devicePixelRatio
  })
}
function hearStage () {
  VZ.conv = dc?.player || null
  VZ.tap?.set({ hear: hearOn(), shown: stageSeen(), hidden: outOfSight(), still: calm(), playing: dockOn() })
}
// Something changed that decides whether it moves, or what it hears.
const lookStage = () => picturing(() => { if (VZ.stage && stageOn()) { hearStage(); VZ.stage.wake() } })
// The cover for the picture: the full one once it is there. Gone with the song, and with the view.
const takeArt = () => picturing(makeArt)
function makeArt () {
  const from = !stageOn() ? null : PV.full.hidden ? PV.img : PV.full
  const made = from && (from === PV.full ? 'full ' + PV.song : from)
  if (made === VZ.from) return
  VZ.from = made
  const turn = ++VZ.turn // off and on again: only the last bitmap asked for is kept
  VZ.art?.close(); VZ.art = null
  if (!from) { VZ.pal = null; return }
  VZ.pal = paletteOf(tiny(PV.img, 64))
  const [w, hi] = from === PV.full ? [from.width, from.height] : [from.naturalWidth, from.naturalHeight]
  const size = artSize(w, hi, { wide: innerWidth, high: innerHeight, ratio: devicePixelRatio })
  if (!size) return
  createImageBitmap(from, size[0] < w ? { resizeWidth: size[0], resizeHeight: size[1], resizeQuality: 'high' } : {})
    .then(b => { if (VZ.turn === turn) { VZ.art = b; lookStage() } else b.close() })
    .catch(() => {}) // without it the picture draws what it draws without a cover
}
for (const type of ['play', 'pause', 'playing', 'seeked']) hear(type, lookStage)
hear('loadedmetadata', () => { VZ.tap?.fresh(); lookStage() })
// The next song took over in the other element (decks.js): from here on it is the one to listen to. Loaded ahead, or not yet half way through a fade, it is not.
decks.turned(el => { picturing(() => VZ.tap?.turn(el)); lookStage() })
document.addEventListener('visibilitychange', lookStage)
for (const q of [CALM, CONTRAST, FORCED]) q.addEventListener('change', lookStage)
function fitView () {
  if (!PV.on) return
  dock.dataset.lay = playingLayout(innerWidth, innerHeight)
  if (!PV.panel.hidden && dock.dataset.lay !== 'wide') LAYERS.open(shutQueue) // the window became narrow: a sheet now
  fitStage()
}
// A dialog opened over the view: Back closes it, not the view under it.
const shutModal = () => { if (!$('#modal').hidden) $('#modal').click() }
new MutationObserver(() => { if ($('#modal').hidden) LAYERS.shut(shutModal); else if (dock.classList.contains('full')) LAYERS.open(shutModal) }).observe($('#modal'), { attributeFilter: ['hidden'] })
function fitStage () {
  const { clientWidth: w, clientHeight: hi } = PV.stage
  lookStage()
  if (!PV.on || !w || !hi) return
  const { cover, lines } = stagePlan({ w, h: hi, side: PV.img ? Math.min(PV.img.naturalWidth, PV.img.naturalHeight) : 0, dpr: devicePixelRatio || 1, least: dockCover(innerWidth, innerHeight), edge: parseFloat(getComputedStyle(PV.head).paddingLeft) || 16 })
  PV.pic.hidden = !cover
  if (cover) Object.assign(PV.pic.style, { left: cover.x + 'px', top: cover.y + 'px', width: cover.size + 'px', height: cover.size + 'px' })
  for (const [k, el] of Object.entries(PV.words)) {
    const at = lines[k]
    el.hidden = !at
    if (at) Object.assign(el.style, { left: at.x + 'px', top: at.y + 'px', fontSize: at.size + 'px' })
  }
}
addEventListener('resize', fitView, { passive: true })
new ResizeObserver(fitStage).observe(PV.stage)
function playingMenu () {
  const now = songNow()
  if (!now) return openRowMenu(PV.menu, { title: 'this song' }, { kind: 'playing', gone: true })
  const e = lib.get(now.h)
  openRowMenu(PV.menu, { title: playingModel({ file: e?.files?.[now.i], name: e?.n })?.title || 'this song', ref: { h: now.h, i: now.i } }, { kind: 'playing', loading: now.loading, kept: !!S.kept, rate: audio.playbackRate, hear: !stageOn() || calm() ? '' : !canCapture(audio) && !dc?.player ? 'none' : hearOn() ? 'on' : 'off' })
}
function pickRate () {
  const close = modal(h('h2', {}, 'speed'), h('div', { class: 'picks' }, rateChoices(audio.playbackRate).map(r =>
    h('button', { class: 'btn sec', type: 'button', 'aria-pressed': String(r === audio.playbackRate), onclick: () => { setRate(r); close() } }, r + '×'))))
  $('#modal [aria-pressed="true"]')?.focus()
}

/* its rows leave when nobody touches anything for a while (playing.js restAt) */
function restSoon () {
  clearTimeout(PV.timer)
  if (!PV.on) return
  const over = !PV.panel.hidden || !!PEERS.open || !!ROW.menu || !$('#modal').hidden || !theater.hidden || !!askbar.querySelector('.askcard')
  const at = restAt({ last: PV.input, playing: dockOn(), loading: onItsWay() || DS.busy, over })
  if (at == null) { wakeView(); PV.input = Date.now(); PV.timer = setTimeout(restSoon, 5000); return }
  if (PV.rest) return
  if (at > Date.now()) { PV.timer = setTimeout(restSoon, at - Date.now()); return }
  PV.rest = true
  // the rows slide out, then the stage lies over them: gone for the eye only, a screen reader still finds them
  dock.classList.add('leaving')
  setTimeout(() => { if (PV.rest) dock.classList.add('rest') }, calm() ? 0 : 240)
}
function wakeView () {
  if (!PV.rest) return
  PV.rest = false
  dock.classList.remove('leaving', 'rest')
}
// -> were the rows away?
function stirView () {
  const was = PV.rest
  PV.input = Date.now()
  wakeView(); restSoon()
  return was
}
function quietly (fn) { PV.quiet = true; try { fn() } finally { PV.quiet = false } }
for (const type of ['pointermove', 'pointerdown', 'mousedown', 'mouseup', 'click', 'pointercancel', 'contextmenu', 'wheel', 'focusin', 'keydown']) {
  addEventListener(type, ev => {
    if (type === 'pointermove') {
      const at = ev.screenX + ',' + ev.screenY
      if (at === PV.at) return // the page moved under a pointer that lies still
      PV.at = at
    }
    if (!PV.on) return
    const to = onInput(ev, PV)
    PV.guard = to.guard
    if (type === 'pointermove') PV.input = Date.now()
    const woke = to.stir && stirView()
    if (!to.swallow && !(type === 'keydown' && woke && onlyWakes(ev, keyAction(ev, { music: true, onControl: !!ev.target?.closest?.('button, a[href], summary') })))) return
    ev.preventDefault(); ev.stopImmediatePropagation()
  }, { capture: true, passive: type === 'wheel' || type === 'pointermove' })
}
// a link in the dock (the book's page) leads to a screen the full-screen player would cover
dock.addEventListener('click', e => { if (e.target.closest?.('a[href]')) setFull(false) })
let dud = null // set while the element just taken has not sounded yet: what to do when it fails
let audioAsk = 0 // the latest request to play (or stop): an older one still waiting gives way
async function playAudio (t, idx, opening = null) {
  const ask = ++audioAsk
  await engine.readyToStream().catch(() => {})
  await decks.leaving // the song left by hand goes quiet first
  if (ask !== audioAsk || (opening && S.opening !== opening)) return
  const hash = t.infoHash
  const e = lib.get(hash)
  const f = t.files[idx]
  const book = bookAt(hash, idx)
  // leaving for something else keeps the place; within a book the place is where it goes next
  if (dk?.book && dk.book.b.id !== book?.b.id) { savePlace(); sleeper.set(0); wayBack.clear(); forgetSwitch(hash, idx); decks.level = 1 }
  S.over = null
  S.going = null
  pausedAt = 0
  DO.plays(S, { hash, idx, kept: nowSec() }, opening?.order)
  if (book && S.wayBack?.id === book.b.id) wayBack.keep(S.wayBack.time)
  S.wayBack = null; early = null
  if (!sameSong(decks.held, { h: hash, i: idx })) fader.end()
  dud = null; decks.settle()
  const faded = decks.fading
  const taken = decks.take({ h: hash, i: idx }, f.streamURL) // it waits in the other element: that one plays now
  audio = decks.now
  updateViewing()
  // a speed a plugin asked for with this file comes first
  const asked = S.rate.get(key(hash, idx))
  S.rate.delete(key(hash, idx))
  setRate(asked ?? (playingBook() ? bookRate() : musicRate))
  if (!tv && !theater.hidden) closeTheater(false)
  audioGuard = createStreamGuard()
  dropConversion()
  const sk = key(hash, idx)
  const hold = S.hold.delete(sk) || !!opening?.held || ask <= restedAt
  S.play.hold = hold
  const turn = S.turn?.key === sk ? S.turn.why : null
  S.turn = null
  if (!turn) { S.owed = []; S.dead.clear() } // the owner's own press: nothing of the list before is owed
  S.play.turn = turn === 'end' || turn === 'next' ? turn : null // else it was chosen, and is waited for
  // a format no browser decodes is converted at once, rather than after a failed first attempt
  const convert = convertFirst(f.path, type => audio.canPlayType(type))
  const wait = !taken && netSong(hash) && !songWhole(hash, idx)
  if (wait) netHold(S.play)
  else if (convert) dockConvert(t, idx, !hold); else if (!taken) audio.src = f.streamURL
  const want = { exact: S.exact.get(sk), start: S.start.get(sk), saved: e?.pos?.[idx]?.[0] }
  S.start.delete(sk); S.exact.delete(sk)
  const from = S.play.from = want.exact ?? want.start ?? want.saved ?? 0
  audioSaved = 0
  const placed = () => {
    const rec = lib.get(hash)?.files?.[idx]
    if (rec && lengthOff(rec.m.dur, audio.duration)) lib.learn(hash, idx, { dur: Math.round(audio.duration) })
    // a place worked out from estimated lengths can lie just past the real end
    if (book && want.exact != null && isFinite(audio.duration)) want.exact = Math.min(want.exact, Math.max(0, audio.duration - 1))
    const at = startAt({ ...want, duration: audio.duration })
    // one taken stands at its start already, or is past it
    if (taken ? (at ?? 0) !== taken.at : at != null) audio.currentTime = at ?? 0
    audio.onloadedmetadata = null
    if (S.play) delete S.play.from
    if (dk?.book) { dk.book = bookAt(hash, idx) || dk.book; dk.mark = -1; drawTime() }
  }
  if (wait) S.play.placed = placed
  else if (!taken) audio.onloadedmetadata = placed
  else if (faded) {
    DS.waiting = false
    placed()
    decks.sounds()
  } else {
    DS.waiting = false // that was the other one's
    placed()
    // it did not play after all: the element that played before loads the song, as it always did
    dud = refused => {
      dud = null
      decks.back(refused); audio = decks.now
      if (ask !== audioAsk) return
      setRate(asked ?? musicRate)
      S.play.from = from
      audio.onloadedmetadata = placed
      audio.src = f.streamURL
      audio.play().catch(() => {})
    }
  }
  const mine = dud
  if (faded && taken) setTimeout(() => { if (!audio.paused) audio.dispatchEvent(new Event('play')) }) // it began while nobody listened to it
  else if (hold || convert || wait) { dud = null; decks.settle() } else {
    audio.play().then(() => { if (mine && dud === mine) { dud = null; decks.sounds() } }, err => {
      if (!mine || dud !== mine) return
      if (err.name === 'AbortError') { dud = null; decks.settle() } else dud(err.name === 'NotAllowedError') // AbortError: stopped, or something else came
    })
  }
  renderDock()
  // tags are at the front of the file we are already streaming: read them now
  const rec = e?.files?.[idx]
  if (rec && needsPeek(rec)) { await applyTags(t, idx); if (S.play?.idx === idx) renderDock(); updateRow(hash, idx) }
}

/* ---- audio the browser cannot decode (dockaudio.js): converted, with a silent stand-in as the clock ---- */
// dc: { t, idx, want, fx (stages.js `fix` progress), abort, source, duration, url, opfs, player }
let dc = null
const convWant = () => !!dc && (dc.player ? dc.player.want : dc.want)
// not playing yet although asked to: being prepared, or held by the converter
const convHeld = () => !!dc && (!dc.player || dc.player.holding)
const dockOn = () => dockPlaying({ paused: audio.paused, holding: convHeld(), want: convWant() })
// a pause the converter made to wait for sound, not the listener's own
const heldPause = () => !!dc?.player?.expectPause
// The listener's pause and play. While converting, the element may already be paused (held) or have no
// source yet: the converter has to hear it.
function pauseAudio () {
  if (dc) { dc.want = false; dc.player?.pause() }
  audio.pause()
  fader.end() // silent already: it makes what is left as loud as ever
  syncPlayIcon(); drawState()
}
function playElement () {
  if (S.play?.wait) { S.play.hold = false; SONGW.at = 0; return void netTick() }
  if (dc && !dc.player) {
    dc.want = true
    // after a failure, or after the theater took the converter: start it again where the stand-in is
    if (dc.source) startConverter(dc)
    else if (dc.fx.phase === 'failed') dockConvert(dc.t, dc.idx, true)
    syncPlayIcon(); drawState()
    return
  }
  audio.play().catch(() => {})
}
// keep: the dock moves on to another file, which may well need the converter too (Stop frees its memory)
function dropConversion (keep = true) {
  const c = dc
  if (!c) return
  dc = null
  c.abort.abort()
  if (c.player) c.player.destroy({ keep }) // idle, the next file's converter is this one
  else if (!tv?.fixing && !tv?.player) import('./fixaudio.js').then(fx => fx.cancel()) // may be loading
  if (c.url) URL.revokeObjectURL(c.url)
  if (c.opfs) removeOpfs(c.opfs)
}
// One converter at a time (ffmpeg.wasm is shared): the theater's Fix audio takes it from the dock, which
// stops; play starts it again. A file still being prepared then waits for play too (startNow).
function yieldDockConverter () {
  if (!dc) return
  const p = dc.player
  dc.player = null; dc.want = false; dc.fx = { phase: 'off' }
  p?.destroy({ keep: true })
  audio.pause()
  syncPlayIcon(); drawState()
}
// Built from one block repeated, so the page never holds the whole length of silence in an array.
function standInBlob (w) {
  const block = new Blob([new Uint8Array(STAND_IN.block).fill(STAND_IN.silence)])
  const parts = [w.header]
  for (let i = 0; i < w.blocks; i++) parts.push(block)
  parts.push(new Uint8Array(w.rest).fill(STAND_IN.silence))
  return new Blob(parts, { type: 'audio/wav' })
}
async function dockConvert (t, idx, want) {
  dropConversion()
  const f = t.files[idx]
  const kind = sourceKind(f.path)
  // the copy's name is known first: a WMA that cannot be cut is copied too, and a cancelled copy is removed
  const c = dc = { t, idx, want, fx: { phase: 'index' }, abort: new AbortController(), opfs: newTemp(t.infoHash, idx, true) }
  const set = fx => { if (dc === c) { c.fx = fx; drawState() } }
  audio.pause(); audio.removeAttribute('src'); audio.load() // the file before it stops now, not once this one is ready
  syncPlayIcon(); drawState()
  try {
    const fx = await import('./fixaudio.js')
    const source = await convertSource(f, { kind, signal: c.abort.signal, set, name: c.opfs, still: () => dc === c, needLength: true })
    if (dc !== c) return
    let duration = usableLength(source.slicer?.duration)
    if (duration == null && source instanceof Blob) { set({ phase: 'loader' }); duration = await fx.fileDuration(source) }
    if (dc !== c) return
    const w = standIn(duration)
    if (!w) throw new Error('could not tell how long the file is')
    c.source = source; c.duration = duration
    c.url = URL.createObjectURL(standInBlob(w))
    // the place it starts at is set by playAudio's own loadedmetadata handler, before the converter looks
    audio.addEventListener('loadedmetadata', () => setTimeout(() => {
      if (dc !== c || c.player) return
      // while the theater converts a film's sound, a file nobody asked to play yet waits for play
      if (startNow({ want: c.want, theater: !!(tv?.fixing || tv?.player) })) startConverter(c)
      else { c.fx = { phase: 'off' }; drawState() }
    }), { once: true })
    audio.src = c.url
  } catch (err) {
    if (dc !== c || err.name === 'AbortError') return
    console.warn('dock audio', err)
    if (convertLater(c)) return
    set({ phase: 'failed' })
  }
}
// a converter that failed on a song of a network that is not whole: most likely its bytes stopped. Twice, and it is said
function convertLater (c) {
  const p = S.play
  if (!p || p.hash !== c.t.infoHash || p.idx !== c.idx || !netSong(p.hash) || songWhole(p.hash, p.idx) || p.unconverted >= 2) return false
  p.unconverted = (p.unconverted || 0) + 1
  dropConversion()
  netHold(p)
  SONGW.at = Date.now() + PROBE_MS
  return true
}
async function startConverter (c) {
  if (tv?.fixing || tv?.player) skipAudio(tv) // one converter at a time; the film plays on without it
  const fx = await import('./fixaudio.js')
  if (dc !== c || c.player) return
  const player = c.player = new fx.PcmPlayer(c.source, audio, p => { if (dc === c && c.player === player) { c.fx = p; drawState() } }, { duration: c.duration, fallback: false })
  player.onFail = err => {
    console.warn('dock audio', err)
    if (dc !== c || c.player !== player) return
    if (convertLater(c)) return
    c.player = null; c.want = false; c.fx = { phase: 'failed' }
    audio.pause(); syncPlayIcon(); drawState()
  }
  player.start(c.want)
}

// A song's dock is built anew at each step: the button pressed keeps the focus, once it can be pressed again.
const dockKey = b => b === DS.vol ? 'vol' : b === DS.peers ? 'peers' : !SB ? null : b.matches('.go') ? 'go' : b === DS.full ? 'full' : Object.keys(SB).find(k => SB[k] === b)
function renderDock () {
  if (dock.contains(document.activeElement)) DS.focus = dockKey(document.activeElement) || DS.focus
  drawDock()
  drawSounds()
  dressFull()
  if (!DS.focus) return
  const b = DS.focus === 'vol' ? DS.vol : DS.focus === 'peers' ? DS.peers : SB && (DS.focus === 'go' ? dock.querySelector('.ctl > .go') : DS.focus === 'full' ? DS.full : SB[DS.focus])
  if (b && document.activeElement === document.body) { if (b.disabled || !b.isConnected) return; quietly(() => b.focus({ preventScroll: true })) }
  DS.focus = null
}
function drawDock () {
  tellRowMenu()
  if (onItsWay()) return drawOpening()
  SB = null
  if (!S.play) { markNowPlaying(); clearMediaKeys(); if (S.over) return drawOver(); if (S.kept) return drawKept(); setFull(false); dock.hidden = true; document.body.classList.remove('has-dock'); return }
  const { hash, idx } = S.play
  const e = lib.get(hash); const f = e.files[idx]; const m = f.m
  const book = bookAt(hash, idx)
  if (!book && isSong(hash, idx)) songButtons()
  const { prev, next } = book || SB ? {} : aroundPlaying(hash, idx)
  const cover = dockPicture({ book: book?.b, file: f, hit: localCat().byRef.get(key(hash, idx)), entry: e })
  const title = book ? book.b.title : m.title || f.p.split('/').pop()
  if (SB) SB.cover = cover
  const author = book && book.b.author !== UNKNOWN_AUTHOR ? book.b.author : ''
  const chapters = book?.marks.length > 1
  // a pointer dragging the bar moves the time shown; the jump is made once, when it is let go
  const slide = ev => { dk.drag = +ev.target.value; drawTime() }
  const land = ev => { dk.drag = null; if (bookNow() != null) seekBook(+ev.target.value); else if (audio.duration) audio.currentTime = +ev.target.value; drawTime() }
  // a bar let go where it was picked up may fire no change (Firefox): the clock must not wait for one
  const letGo = () => { const d = dk; setTimeout(() => { if (d === dk && d.drag != null) { d.drag = null; drawTime() } }, 250) }
  dk = {
    book,
    cover, // its picture's key or data: URL, for a remote (padPic)
    prev: !!prev,
    next: !!next,
    drag: null,
    mark: -1,
    chap: h('button', { class: 'chap', type: 'button', title: 'Chapters', onclick: chapterMenu }),
    chapLeft: h('span', { class: 'chleft' }),
    note: h('span', { class: 'note' }),
    read: book?.b.texts && canRead(book.b.texts[0]) && h('button', { class: 'dread', type: 'button', title: 'Read on from here', onclick: () => readHeard(dk.book.b, bookNow()) }, PAIR_TEXT.read),
    tie: book?.b.texts && h('div', { class: 'dtie', hidden: true }, h('button', { class: 'dread', type: 'button', onclick: tiePlace }, PAIR_TEXT.tie), h('small', {}, PAIR_TEXT.ties)),
    tied: 0,
    moon: book && ib('moon', 'Sleep timer', sleepMenu),
    play: ib('play', 'Play', toggleDock, { cls: 'go', data: { padStart: '' } }),
    seek: book
      ? h('input', { type: 'range', min: 0, max: 1, step: 5, value: 0, 'aria-label': 'Place in the book', oninput: slide, onchange: land, onpointerup: letGo, onpointercancel: letGo, onblur: letGo })
      : h('input', { type: 'range', min: 0, max: 1000, value: 0, 'aria-label': 'Seek', oninput: ev => { if (audio.duration) audio.currentTime = ev.target.value / 1000 * audio.duration } }),
    cur: h('time', {}, '0:00'), dur: h('time', {}, m.dur ? fmtTime(m.dur) : '–:––'),
    rate: h('select', { class: 'rate', 'aria-label': 'Playback speed', title: 'Playback speed', onchange: ev => (m.type === 'chapter' ? setBookRate : setRate)(+ev.target.value) },
      rateChoices(audio.playbackRate, book ? BOOK_RATES : undefined).map(r => h('option', { value: String(r), selected: r === audio.playbackRate || null }, r + '×')))
  }
  fillDock(
    h('div', { class: 'ficon audio', ...artProps(cover, hash) }, !cover && icon('audio')),
    h('div', { class: 'info' }, h('div', { class: 'tt' }, SB?.eq, SB?.mark, book ? h('a', { href: href.book(book.b.id) }, title) : title),
      h('div', { class: 'dsub' }, DS.box,
        book
          ? h('div', { class: 'ar' }, author && h('span', { class: 'who' }, author), chapters && dk.chap, chapters && dk.chapLeft, dk.note)
          : h('div', { class: 'ar' }, playingLine(m) || e.n),
        DS.peers),
      h('div', { class: 'seek' }, dk.cur, dk.seek, dk.dur, DS.vol)),
    h('div', { class: 'ctl' },
      // .tp: the transport a remote reaches in the full-screen dock (pad-focus.js)
      SB?.shuffle,
      chapters && ib('prev', 'Previous chapter', () => stepChapter(-1), { cls: 'wide tp' }),
      book ? by30('back30', 'Back 30 seconds', -30) : SB?.prev || ib('prev', 'Previous track', () => stepAudio(-1), { cls: 'tp', disabled: !prev }), dk.play,
      book ? by30('ahead30', 'Ahead 30 seconds', 30) : SB?.fwd || ib('next', 'Next track', () => stepAudio(1), { cls: 'tp', disabled: !next }),
      SB?.repeat, SB && h('i', { class: 'brk' }), SB?.queue, // on a phone's full screen the rest goes on a line below
      chapters && ib('next', 'Next chapter', () => stepChapter(1), { cls: 'wide tp' }), dk.rate, dk.moon, dk.read,
      ib('link', 'Share', () => openShare(hash, idx, audio.currentTime > 5 ? audio.currentTime : 0), { cls: book ? 'wide' : '' }),
      !(book?.chapters.length > 1) && ib('download', 'Download', () => saveFile(hash, idx), { cls: book ? 'wide' : '' }),
      DS.full,
      ib('close', 'Stop', stopAudio)), dk.tie, DS.live)
  dock.classList.toggle('book', !!book)
  dock.hidden = false
  document.body.classList.add('has-dock')
  syncPlayIcon()
  drawTime()
  drawState()
  markNowPlaying()
  if ('mediaSession' in navigator) {
    // a picture's key is not an address: only one already read can be shown
    const art = cover?.startsWith('data:') ? cover : cover && lib.cachedThumb(cover)
    navigator.mediaSession.metadata = new MediaMetadata({ title, artist: book ? author : m.artist || '', album: book ? book.b.series || '' : m.album || e.n || '', artwork: art ? [{ src: art }] : [] })
    const on = mediaKey
    // a headset's next and previous would jump to another file: in a book they move 30 seconds
    on('previoustrack', () => book ? skipBook(-30) : stepAudio(-1))
    on('nexttrack', () => book ? skipBook(30) : stepAudio(1))
    // always ours: the browser's own would play the silent stand-in of a converted file without its sound,
    // and could not pause one the converter holds
    on('play', () => { if (book && tv?.video) tv.video.play().catch(() => {}); else resumeDock() })
    on('pause', () => { if (tv?.video && !tv.video.paused) tv.video.pause(); else pauseAudio() })
    on('seekbackward', book ? d => skipBook(-(d.seekOffset || 30)) : null)
    on('seekforward', book ? d => skipBook(d.seekOffset || 30) : null)
    on('seekto', book ? d => { if (bookNow() != null) seekBook(d.seekTime); else audio.currentTime = d.seekTime } : null)
  }
}
function mediaKey (name, fn) { try { navigator.mediaSession.setActionHandler(name, fn) } catch { /* not known to this browser */ } }
// Nothing in the dock: its handlers would otherwise answer a film's media keys with the stopped book.
function clearMediaKeys () {
  if (!('mediaSession' in navigator)) return
  navigator.mediaSession.metadata = null
  for (const name of ['previoustrack', 'nexttrack', 'play', 'pause', 'seekbackward', 'seekforward', 'seekto']) mediaKey(name, null)
}
const by30 = (name, label, d) => { const b = ib(name, label, () => skipBook(d), { cls: 'tp' }); b.append(h('span', { class: 'n', 'aria-hidden': 'true' }, '30')); return b }
// The dock's clock and bar: of the whole book when its length is known, else of the file.
function drawTime () {
  if (!dk || !S.play) return
  const line = dk.book && timeline(dk.book.chapters)
  const total = line ? line.total : audio.duration
  const now = dk.drag ?? (line ? bookNow() : playhead())
  setText(dk.cur, fmtTime(now))
  if (dk.book) drawBook(line ? now : null)
  if (!(total > 0) || !isFinite(total)) return
  // what a listener asks of a long book is how much is left, at the speed they hear it
  setText(dk.dur, line ? leftText(dk.book.chapters, now, audio.playbackRate) : fmtTime(total))
  if (dk.book) {
    dk.seek.max = Math.ceil(total)
    dk.seek.setAttribute('aria-valuetext', `${fmtTime(now)} of ${fmtTime(total)}`)
    if (dk.drag == null) dk.seek.value = now
  } else dk.seek.value = now / total * 1000
  dk.seek.style.setProperty('--p', (now / total * 100) + '%')
}
// The line under the title: the chapter, what is left of it, and a way back or the sleep timer.
function drawBook (now) {
  const { chapters, marks, at } = dk.book
  const place = dk.drag != null ? placeAt(chapters, dk.drag) : { at, t: playhead() }
  const n = markAt(marks, place.at, place.t)
  if (marks.length > 1) {
    setText(dk.chap, marks[n].title)
    const left = markLeft(marks, n, chapters, now)
    setText(dk.chapLeft, left == null ? '' : fmtDuration(Math.max(1, left / (audio.playbackRate || 1))) + ' left in chapter')
  }
  if (dk.drag == null && n !== dk.mark) { dk.mark = n; markNowPlaying() }
  if (wayBack.time == null) backIsOld()
  const first = wayBack.time == null && backHere() ? heardBack.first : null
  const back = wayBack.time ?? (first?.done ? 'finished' : first?.T)
  const words = back != null ? 'back to ' + (first?.done ? back : fmtTime(back)) : sleepText(sleeper)
  if (dk.note.textContent !== words) dk.note.replaceChildren(back != null ? h('button', { class: 'link', type: 'button', onclick: goBack }, words) : words)
  if (Date.now() - dk.tied > 1500) drawTie()
  dk.moon.classList.toggle('on', !!sleeper.choice)
  dk.moon.title = sleepText(sleeper) || 'Sleep timer'
}
function mediaPosition () {
  const line = dk?.book && timeline(dk.book.chapters)
  try {
    if (line) navigator.mediaSession?.setPositionState?.({ duration: line.total, position: Math.min(bookNow() || 0, line.total), playbackRate: audio.playbackRate || 1 })
    else navigator.mediaSession?.setPositionState?.()
  } catch { /* the browser works it out from the element */ }
}
function syncPlayIcon () {
  if (!dk) return
  const on = dockOn()
  const label = on ? 'Pause' : 'Play'
  dk.play.replaceChildren(icon(on ? 'pause' : 'play'))
  dk.play.setAttribute('aria-label', label); dk.play.title = label
}
// A file a plugin's media type claimed is not in the catalog: step through its torrent's audio instead.
function aroundPlaying (hash, idx) {
  // one file of its own in the catalog (a book in one m4b) has no neighbours: that is the answer
  if (localCat().byRef.has(key(hash, idx))) return around(hash, idx)
  const e = lib.get(hash)
  return { prev: nextInTorrent(e, idx, -1, cmpRef), next: nextInTorrent(e, idx, 1, cmpRef) }
}
const cmpRef = (a, b) => fileOrder({ m: a.f.m, f: a.f }, { m: b.f.m, f: b.f })
// alone: a plugin's press, which chooses no new file of a network's item
function stepAudio (d, alone = false) {
  const song = songNow()
  if (song) return stepSong(d < 0 ? 'previous' : 'next', song, alone)
  if (!S.play) return
  const n = aroundPlaying(S.play.hash, S.play.idx)[d < 0 ? 'prev' : 'next']
  if (n && !alone) started(n.h, n.i)
  if (n && chosenNet(n.h, n.i)) openFile(n.h, n.i)
}

/* ---- the order songs play in (playorder.js) ---- */
// Only a file the catalog files in an album: a book, a chapter, a file a plugin's media type claimed and anything
// else goes on as stepAudio always did, whatever shuffle and repeat say.
const isSong = (hash, idx) => localCat().byRef.get(key(hash, idx))?.kind === 'album'
const modes = () => ({ shuffle: lib.pref('shuffle') === 1, repeat: PO.repeatOf(lib.pref('repeat')) })
const newSeed = () => crypto.getRandomValues(new Uint32Array(1))[0]
const orderFrom = (ctx, song) => PO.newOrder(ctx, newSeed(), song, picksOf(localCat(), ctx, song))
const orderOf = (hash, idx) => isSong(hash, idx) ? orderFrom('album:' + localCat().byRef.get(key(hash, idx)).item.id, { h: hash, i: idx }) : null
// Asked for and not there yet: the dock shows it, not what the element holds.
const onItsWay = () => !!S.opening && !sameRecording(S.opening)
// The song the dock is about, on its way or in the element, with its order; null for anything else.
function songNow () {
  followLists()
  const { from, h: hh, i, order } = DO.about(S) || {}
  if (!from || (from === 'play' && !isSong(hh, i))) return null
  return { h: hh, i, order: order || (S.order = orderOf(hh, i)), loading: from === 'opening' && onItsWay() }
}
const setOrder = order => DO.setOrder(S, order)
// The songs of an order: worked out again only when the library changed, or when the song it stands at is not among them.
let listed = {}
function songsFor (order) {
  const { ctx, picks, at } = order
  if (ctx.startsWith(LIST_CTX)) return listSongsFor(order)
  const rev = SRC.loud + ':' + PL.rev + ':' + BI.rev + ':' + MI.rev + ':' + RD.rev
  if (listed.rev !== rev || listed.ctx !== ctx || listed.picks !== picks || !listed.songs.some(s => s.id === at.id)) {
    const around = songsAround(localCat(), order)
    if (around.order !== order) setOrder(order = around.order)
    listed = { rev, ctx, picks, songs: around.songs }
  }
  return { songs: listed.songs, order }
}
// A playlist's: what was taken out while it played keeps its place until the order has gone on (listview.js keepPlace).
function listSongsFor (order) {
  const { ctx, picks, at } = order
  const rev = listRev()
  if (listed.rev !== rev || listed.ctx !== ctx || (listed.kept && listed.kept !== at.id)) {
    listed = { rev, ctx, picks, ...keepPlace(listed.ctx === ctx ? listed.songs : [], songsInList(ctx.slice(LIST_CTX.length)), at) }
  }
  const to = standAt(listed.songs, order)
  if (to !== order) setOrder(to)
  return { songs: listed.songs, order: to }
}
// A song only a linked library has is played from the queue, where the user put it: that adds its torrent, as a press does.
// revive false: goes past one whose torrent the user removed here, which a linked Mote still has.
// alone: nobody presses for it. Then a file from a network that is neither whole nor chosen is passed over, and stays.
const inReach = ({ h: hh, i, q }, revive = true, alone = false) => {
  if (netOf(hh) && (!heldNet(hh) || (alone && !chosenNet(hh, i)))) return 'away' // passed over, and it stays
  const here = isSong(hh, i)
  const who = !here && !!q && wholeCat().byRef.get(key(hh, i))?.kind === 'album' && whoLists(hh, sourcesOf())
  return reach({
    here,
    queued: !!q,
    far: who === 'here',
    away: who === 'away',
    held: lib.has(hh),
    listed: !!lib.get(hh)?.files?.length,
    removed: !lib.has(hh) && lib.stampOf(hh) != null,
    linked: remotesOn() && R.list.every(r => R.status.get(r.id) === 'online'),
    revive
  })
}
// ... and so in a playlist
const reachIn = (order, alone) => order.ctx.startsWith(LIST_CTX) ? s => inReach({ ...s, q: true }, !!s.q, alone) : s => inReach(s, true, alone)
// the songs of an order, without the files nobody chose when it goes on alone
const standsAt = (at, alone) => { const s = songsFor(at); return alone ? { ...s, songs: PO.byItself(s.songs, s.order, x => chosenNet(x.h, x.i)) } : s }
function songStep (why, now, alone = why === 'end') {
  const to = plainStep(why, now, alone)
  if (!S.owed.length || why === 'previous' || to?.again || (why === 'end' && now.loading)) return to
  return owedStep(now, to)
}
const plainStep = (why, now, alone) => PO.step(why, {
  ...standsAt(now.order, alone),
  queue: S.queue,
  modes: modes(),
  loading: now.loading,
  seconds: S.kept ? comePlace().at : audio.readyState ? audio.currentTime : 0,
  ended: audio.ended,
  has: reachIn(now.order, alone)
})
// The song that follows by itself, as things stand; null for a book, the same one again, and one that is still on its way.
function songAfter () {
  if (!S.play || S.opening || S.kept || dk?.book) return null
  const now = songNow()
  const to = now && songStep('end', now)
  return to?.song && acts(to.song.h) ? { ...to.song, fresh: to.fresh } : null
}
// Shortly before the end it is loaded into the other element. What waits there is looked at again when it is wanted
// (decks.take): a queue, an order or a torrent that changed costs nothing but the head start.
let readyAt = 0
const ahead = createAhead()
let early = null // the torrent opened for it, until its turn
function readyNext () {
  // a last timeupdate comes after the browser says paused, and before ended; what is on its way may be what waits
  if (audio.ended || S.opening || (decks.fading && !decks.held)) return
  if (Date.now() - readyAt < 1000) return
  readyAt = Date.now()
  const { paused, duration, buffered } = audio
  const may = mayLoad({ device: DEVICE, hidden: document.hidden || away, book: !!dk?.book, converting: !!dc, paused, at: audio.currentTime, duration, rate: audio.playbackRate, buffered, fade: fadeOf(lib.pref('fade')) })
  const to = may ? songAfter() : null
  if (!to) return decks.drop()
  const t = S.live.get(to.h)
  const f = t?.ready && t.files[to.i]
  if (f && !(netSong(to.h) && !songWhole(to.h, to.i)) && !convertFirst(f.path, type => audio.canPlayType(type))) decks.load(to, f.streamURL, duration => startAt({ start: to.fresh ? 0 : null, saved: lib.get(to.h)?.pos?.[to.i]?.[0], duration })); else decks.drop()
  if (ahead(S.play, to, t)) openEarly(to.h) // its torrent is not open yet: what the end of this song would do
}
// One that fails is let go of without a word: at the song's turn it is opened anew, and that says what is wrong.
async function openEarly (hash) {
  early = hash
  let t = null
  try { t = await connect(hash); await whenReady(t) } catch {
    if (early === hash) early = null
    if (t && !t.ready && !inUse(hash) && S.live.get(hash) === t) { S.live.delete(hash); engine.destroy(t) }
  }
}
// What waits is let go of once it is neither what follows nor what was asked for: the queue, the order or the library changed.
function tidyNext () {
  const { held } = decks
  if (held && !sameSong(held, S.opening ? { h: S.opening.hash, i: S.opening.idx } : songAfter())) decks.drop()
}
const sameSong = (a, b) => !!a && !!b && a.h === b.h && a.i === b.i
decks.changed(() => updateViewing())
hear('timeupdate', readyNext)
addEventListener('visibilitychange', () => {
  if (!awayPhone()) return
  fader.end(); decks.drop()
})
// What was asked for does not come: it may be the one that waits, or sounds already under the last seconds of this one.
function dropNext () {
  if (decks.fading) audio.pause()
  decks.drop()
}

/* ---- songs that run into each other (fader.js; when and how loud: fades.js; the two elements: decks.js) ---- */
const awayPhone = () => (document.hidden || away) && (DEVICE === 'android' || DEVICE === 'ios')
const fader = createFader(decks, fadeDock({
  S,
  around,
  song: () => songNow(),
  next: () => songAfter(),
  film: () => !theater.hidden,
  book: () => dk?.book,
  converting: () => dc,
  away: awayPhone,
  hidden: () => document.hidden || away,
  setting: () => fadeOf(lib.pref('fade')),
  step: song => stepSong('end', song),
  pause: () => pauseAudio(),
  progress: (...heard) => lib.setProgress(...heard)
}))
function stepSong (why, now, alone) {
  const to = songStep(why, now, alone)
  if (!to) return
  S.queue = to.queue // taken out at the press: what is changed in the queue while the song loads stays changed
  if (to.song?.q) cleared = null
  if (to.gone) toast(goneWords(to.gone))
  if (!to.song && !to.again) return drawModes() // the end: only the queue has changed
  if (to.again && S.kept) { setOrder(to.order); S.kept.from = 0; if (to.play) playKept(); else renderDock(); return } // nothing in the element to start again
  if (to.again) { setOrder(to.order); drawModes(); markNowPlaying(); audio.currentTime = 0; if (to.play) playElement(); return }
  if (to.fresh) S.start.set(key(to.song.h, to.song.i), 0)
  S.owed = S.owed.filter(s => !sameSong(s, to.song)) // once
  S.turn = { key: key(to.song.h, to.song.i), why: why === 'previous' ? 'back' : why }
  if (why !== 'end' && !alone) started(to.song.h, to.song.i)
  openFile(to.song.h, to.song.i, to.order)
}
function setShuffle (on) {
  lib.setPref('shuffle', on ? 1 : null)
  const now = songNow()
  if (now) setOrder(PO.reshuffle(now.order, newSeed(), now))
  drawModes()
}
const setRepeat = () => putRepeat(PO.cycleRepeat(modes().repeat))
function putRepeat (r) {
  lib.setPref('repeat', r === 'off' ? null : r)
  drawModes()
}
// The buttons of a song in the dock, the same while it is still on its way; null when the dock holds anything else.
let SB = null
function songButtons () {
  SB = {
    next: false,
    shuffle: ib('shuffle', 'Shuffle', () => setShuffle(!modes().shuffle), { cls: 'mode tp', tip: 'Shuffle (s)' }),
    prev: ib('prev', 'Previous track', () => stepAudio(-1), { cls: 'tp' }), // always does something: before the first song, it starts that one again
    fwd: ib('next', 'Next track', () => stepAudio(1), { cls: 'tp' }),
    repeat: ib('repeat', 'Repeat', setRepeat, { cls: 'mode tp' }),
    queue: ib('queue', 'Queue', showQueue, { cls: 'queueb tp', 'aria-haspopup': 'dialog' }),
    eq: soundMark(),
    mark: h('span', { class: 'modemark', role: 'img' }, icon('shuffle'), h('span', { class: 'rep' }, icon('repeat'))) // where the bar has no room for the two
  }
  SB.repeat.append(h('span', { class: 'n', 'aria-hidden': 'true' }, '1'))
  drawModes()
  return SB
}
// In place, not with the whole dock: the focus stays on the button pressed.
// On a first visit play is often pressed before the page has read the song's picture: the dock takes it when it comes.
function coverCame () {
  const on = SB && DO.about(S)
  const own = on && lib.get(on.h)?.files?.[on.i]?.th
  if (!on || (own && own === SB.cover)) return // its own already: no look into the catalog, which is built again after every change
  const now = songNow()
  const e = now && lib.get(now.h)
  const cover = e && dockPicture({ file: e.files?.[now.i], hit: localCat().byRef.get(key(now.h, now.i)), entry: e })
  if (!cover || cover === SB.cover) return
  SB.cover = cover
  if (dk && !now.loading && !S.kept) dk.cover = cover
  dock.querySelector('.ficon')?.replaceWith(h('div', { class: 'ficon audio', ...artProps(cover, now.h) }))
  dressFull()
  systemCover(cover)
}
// The lock screen's picture for the song in the element, when it comes after the dock was drawn.
async function systemCover (cover) {
  const art = cover.startsWith('data:') ? cover : await lib.thumb(cover)
  const card = navigator.mediaSession?.metadata
  if (art && card && S.play && !onItsWay() && SB?.cover === cover) card.artwork = [{ src: art }]
}
function drawModes () {
  keepMusic()
  tellRowMenu()
  const now = SB && songNow()
  if (!now) return
  const { shuffle, repeat } = modes()
  const turn = (b, on) => { b.setAttribute('aria-pressed', on); b.classList.toggle('on', on) }
  turn(SB.shuffle, shuffle); turn(SB.repeat, repeat !== 'off')
  SB.repeat.setAttribute('aria-label', 'Repeat ' + repeat); SB.repeat.title = `Repeat ${repeat} (r)`
  for (const el of [SB.repeat, SB.mark]) el.classList.toggle('one', repeat === 'one')
  SB.mark.hidden = !shuffle && repeat === 'off'
  SB.mark.firstChild.style.display = shuffle ? '' : 'none'
  SB.mark.lastChild.hidden = repeat === 'off'
  SB.mark.setAttribute('aria-label', [shuffle && 'shuffle on', repeat !== 'off' && 'repeat ' + repeat].filter(Boolean).join(', '))
  SB.queue.classList.toggle('on', S.queue.length > 0)
  SB.queue.title = 'Queue' + (S.queue.length ? ': ' + plural(S.queue.length, 'song') : '')
  SB.queue.setAttribute('aria-label', SB.queue.title)
  PV.q.title = SB.queue.title + ' (q)'; PV.q.setAttribute('aria-label', SB.queue.title)
  const on = songStep('next', now)
  SB.next = !!(on?.song || on?.again)
  SB.fwd.disabled = !SB.next
  if (QP) drawQueue()
  padSoon()
}

/* the music after a reload (comeback.js): written when the song, its order or the queue changes, never with the time */
const NOW = createKeeper(localStorage)
let cameBack = false // until it was read, nothing is written over it
function passNow (order) {
  if (!modes().shuffle) return null
  // a playlist's: all its entries, by the list alone. Which of them can be played now is another matter after a reload.
  if (order.ctx.startsWith(LIST_CTX)) return PO.passOf(everyEntry(lib.playlist(order.ctx.slice(LIST_CTX.length))?.songs || []), order, true)
  const stands = songsFor(order)
  return PO.passOf(stands.songs, stands.order, true)
}
let ours = new Set() // DO.heldOf, as of the last change here
function keepMusic () {
  if (!cameBack) return
  ours = DO.heldOf(S, lib.has)
  const now = songNow()
  const order = now && !leftUs(now.h) ? now.order : null
  NOW.save({ order, queue: S.queue }, () => ({ pass: passNow(order), picks: picksThatCount(localCat(), order.picks) }))
}
// Removed from here, and no linked Mote has it: one only a linked library has never was here.
const leftUs = hh => !lib.has(hh) && lib.stampOf(hh) != null && !findRemote(hh, sourcesOf())
function comeBack () {
  const was = NOW.read(queueId)
  const left = was && (without(was, leftUs) || was)
  if (left) S.queue = left.queue
  if (left?.order && isSong(left.order.now.h, left.order.now.i)) {
    const order = { ...left.order, picks: picksOf(localCat(), left.order.ctx, left.order.at, left.order.picks) }
    DO.cameBack(S, hearAgain(order, was.odd, passNow(order)))
    // a playlist changed from here on: its entries are followed in what came back too
    if (order.ctx.startsWith(LIST_CTX)) { const id = order.ctx.slice(LIST_CTX.length); LV.was.set(id, lib.playlist(id)?.songs || []) }
  }
  if (was && left === was && !!was.order === !!S.kept) NOW.seen({ order: S.kept?.order || null, queue: S.queue })
  cameBack = true
  if (S.kept) renderDock(); else keepMusic()
}
function playKept () { const { order, from } = S.kept; if (from != null) S.start.set(key(order.now.h, order.now.i), from); playFile(order.now.h, order.now.i, order) }
// As far into the song as play will start it.
function comePlace () {
  const { h: hh, i } = S.kept.order.now; const e = lib.get(hh)
  const dur = e?.files?.[i]?.m.dur || 0
  return { at: S.kept.from ?? (startAt({ saved: e?.pos?.[i]?.[0], duration: dur || Infinity }) || 0), dur }
}
function drawKept () {
  const { h: hh, i } = S.kept.order.now
  const e = lib.get(hh); const f = e.files[i]
  const cover = dockPicture({ file: f, hit: localCat().byRef.get(key(hh, i)), entry: e })
  const { at, dur } = comePlace()
  songButtons().cover = cover
  fillDock(
    h('div', { class: 'ficon audio', ...artProps(cover, hh) }, !cover && icon('audio')),
    h('div', { class: 'info' }, h('div', { class: 'tt' }, SB.eq, SB.mark, f.m.title || f.p.split('/').pop()),
      h('div', { class: 'dsub' }, h('div', { class: 'ar' }, playingLine(f.m) || e.n)),
      h('div', { class: 'seek' }, h('time', {}, fmtTime(at)), h('input', { type: 'range', min: 0, max: Math.ceil(dur) || 1, value: Math.floor(at), disabled: true, 'aria-label': 'Seek', 'aria-valuetext': fmtTime(at) + (dur ? ' of ' + fmtTime(dur) : '') }), h('time', {}, dur ? fmtTime(dur) : '–:––'))),
    h('div', { class: 'ctl' }, SB.shuffle, SB.prev, ib('play', 'Play', playKept, { cls: 'go', data: { padStart: '' } }), SB.fwd, SB.repeat, h('i', { class: 'brk' }), SB.queue, DS.full, ib('close', 'Stop', stopAudio)), DS.live)
  dock.classList.remove('book', 'busy')
  dock.hidden = false
  document.body.classList.add('has-dock')
}
// A torrent that leaves the library takes its songs along: from the queue, the history and the song that came back.
lib.onChange(() => {
  if (!cameBack) return
  // not songNow: that asks the catalog, which is built again after every change
  // removed here: gone also when a linked Mote has it, or its turn would add it again without a press
  const left = DO.leave(S, hh => (ours.has(hh) && !lib.has(hh)) || leftUs(hh))
  ours = DO.heldOf(S, lib.has)
  if (!left) return
  if (left.queued) { // many torrents removed at once are told one by one, and said once
    goneSoon += left.queued
    clearTimeout(goneTimer); goneTimer = setTimeout(() => { toast(goneWords(goneSoon)); goneSoon = 0 }, 300)
  }
  if (left.dropped) renderDock(); else drawModes()
})
let goneSoon = 0; let goneTimer = 0
function dropKept () { S.kept = null; renderDock() }

/* the queue (playorder.js): what plays before the order goes on, and the dialog that shows both */
const dockHolds = () => !!(S.play || S.opening || S.kept)
const queueId = () => 'q' + newSeed().toString(36) + Date.now().toString(36)
function queueSong (ref, front = false) {
  const to = enqueue({ queue: S.queue, song: ref, id: queueId(), front, dock: { any: dockHolds(), song: !!SB, ended: audio.ended && !onItsWay() }, repeat: modes().repeat, far: !lib.has(ref.h) })
  if (to.act === 'play') return void playFile(ref.h, ref.i)
  if (to.act === 'full') return toast(to.say, 'bad')
  S.queue = to.queue
  drawModes()
  if (to.act === 'step') stepAudio(1); else toast(to.say, 'queued')
}
let cleared = null // what clear took, until it is brought back or a queued song plays
function clearQueue () {
  const was = cleared = S.queue
  S.queue = []
  toast('The queue is empty', '', { label: 'undo', run: () => { if (cleared === was) unclearQueue() } })
  queueMoved()
}
function unclearQueue () {
  const all = S.queue.length + cleared.length
  S.queue = unclear(S.queue, cleared)
  cleared = null
  const said = backWords(S.queue.length, all)
  if (all > S.queue.length) toast(said)
  queueMoved(all > S.queue.length ? '' : said)
  // pressed in the message, over the open dialog: the button is gone, and the focus belongs in here
  if (QP && !QP.parentElement.contains(document.activeElement)) QP.parentElement.focus()
}
function queueMoved (said) { drawModes(); if (QP && !SB) drawQueue(); if (said) say(said) }
// What a row says of a song: from the library, else from a linked one; null when neither has it any more.
function aboutSong ({ h: hh, i }) {
  const hit = isSong(hh, i) ? localCat().byRef.get(key(hh, i)) : wholeCat().byRef.get(key(hh, i))
  const al = hit?.kind === 'album' ? hit.item : null
  const t = al?.versions.flatMap(v => v.tracks).find(t => t.ref.h === hh && t.ref.i === i)
  return t ? { title: t.title, artist: trackArtist(t, al) || al.artist } : null
}
// ... and as a playlist keeps it. t: what the row says, for a song no catalog names
const namedSong = (ref, t) => songOfTrack({ ref, title: t?.title, artist: t?.artist, ...aboutSong(ref) })
const NEXT_SHOWN = 20
let QP = null // the open dialog's content
// What an order plays: its album or artist, or all the music.
const sourceName = ({ ctx }) => { const list = ctx.startsWith(LIST_CTX); return sourceWords({ music: ctx === 'music', list, from: list ? lib.playlist(ctx.slice(LIST_CTX.length)) : localCat().byId.get(ctx) }) }
// In the playing view: beside the stage, or over all but the head.
function shutQueue (refocus = true) {
  if (PV.panel.hidden) return
  PV.panel.hidden = true
  PV.panel.replaceChildren()
  QP = null
  dock.classList.remove('q')
  PV.q.classList.remove('on'); PV.q.setAttribute('aria-expanded', 'false')
  LAYERS.shut(shutQueue)
  if (refocus) PV.q.focus({ preventScroll: true })
  restSoon()
}
function openQueue () {
  if (dock.dataset.lay !== 'wide') shutPeers() // the list covers everything
  QP = h('div', { class: 'queue' })
  PV.panel.replaceChildren(QP)
  PV.panel.hidden = false
  dock.classList.add('q')
  PV.q.classList.add('on'); PV.q.setAttribute('aria-expanded', 'true')
  drawQueue()
  if (dock.dataset.lay !== 'wide') LAYERS.open(shutQueue)
  PV.panel.focus({ preventScroll: true })
  restSoon()
}
function showQueue () {
  document.querySelectorAll('.toast.queued').forEach(t => t.remove()) // what they say is in the list, and on a phone they lie over it
  if (PV.on) { if (PV.panel.hidden) openQueue(); else shutQueue(); return }
  const box = h('div', { class: 'queue' })
  modal(h('h2', {}, 'queue'), box)
  box.parentElement.addEventListener('closed', () => {
    if (QP === box) QP = null
    // the dock was drawn again meanwhile: the button that opened this is another one now
    queueMicrotask(() => { if (document.activeElement === document.body) [SB?.queue, DS.full].find(b => b?.getClientRects().length)?.focus() })
  })
  QP = box
  drawQueue()
  box.parentElement.focus() // not on a button: Enter pressed twice on Queue must change nothing
}
function drawQueue () {
  const now = SB && songNow()
  const had = QP.contains(document.activeElement) ? document.activeElement.dataset.k : null
  const at = had ? [...QP.querySelectorAll('[data-q]')].findIndex(r => r.contains(document.activeElement)) : -1
  const row = (s, n, acts) => {
    const about = aboutSong(s)
    return h('div', { class: 'row trk', data: acts ? { q: s.id } : {} },
      h('span', { class: 'num' }, n),
      h('div', { class: 'rmain' + (about ? '' : ' gone') }, h('div', {}, about ? about.title : lostWords(inReach(s), s.loading)), about && h('div', { class: 'rs' }, about.artist)),
      h('span'), acts && h('span', { class: 'qact' }, acts(about?.title || 'this song')))
  }
  const change = (q, said) => { S.queue = q; queueMoved(said) }
  const move = (s, d, name) => { const q = PO.queueMove(S.queue, s.id, d); change(q, `${name}: ${q.findIndex(e => e.id === s.id) + 1} of ${q.length}`) }
  const queued = S.queue.map((s, n) => row(s, n + 1, name => [
    ib('up', 'Move up: ' + name, () => move(s, -1, name), { tip: 'Move up', disabled: n === 0, data: { k: 'up:' + s.id } }),
    ib('down', 'Move down: ' + name, () => move(s, 1, name), { tip: 'Move down', disabled: n === S.queue.length - 1, data: { k: 'down:' + s.id } }),
    ib('close', 'Remove: ' + name, () => change(PO.queueDrop(S.queue, s.id), 'Removed ' + name), { tip: 'Remove', data: { k: 'drop:' + s.id } })]))
  const stands = now && standsAt(now.order, true)
  const coming = now ? once(PO.upcoming(stands.songs, stands.order, modes(), NEXT_SHOWN, reachIn(stands.order, true))) : []
  QP.replaceChildren(...[
    h('h3', {}, 'now playing'),
    now ? row(now, '') : h('p', { class: 'small' }, 'No music.'),
    now && modes().repeat === 'one' && h('p', { class: 'small' }, 'Repeat one is on: this song plays again until you press next.'),
    h('div', { class: 'qhead' }, h('h3', {}, 'next in queue'), S.queue.length > 0
      ? h('button', { class: 'btn sec sm', type: 'button', data: { k: 'clear', pad: 'skip' }, onclick: clearQueue }, 'clear')
      : cleared && h('button', { class: 'btn sec sm', type: 'button', data: { k: 'undo', pad: 'skip' }, onclick: unclearQueue }, 'undo')),
    ...(queued.length ? queued : [h('p', { class: 'small' }, 'Nothing. A song’s menu has play next and add to queue.')]),
    now && h('h3', {}, 'next from ' + sourceName(now.order)),
    ...(coming.length ? coming.map((s, n) => row(s, n + 1)) : [now && h('p', { class: 'small' }, 'Nothing: the music ends there.')])
  ].filter(Boolean))
  if (!had) return
  const k = queueFocus(had, at, S.queue)
  ;((k && QP.querySelector(`[data-k="${CSS.escape(k)}"]`)) || QP.parentElement).focus()
}
function stopAudio () { audio.pause(); fader.end(); dud = early = null; decks.drop(); decks.settle(); S.opening = S.kept = null; savePlace(); sleeper.set(0); wayBack.clear(); heardBack.clear(); decks.level = 1; audioAsk++; dropConversion(false); audio.removeAttribute('src'); audio.load(); S.play = null; renderDock(); gc(true); updateLive(); updateViewing(); if (pageRoute().view === 'book') refreshSection() }
hear('play', syncPlayIcon)
// a converted file's stand-in started by something else (the OS, a plugin) while no converter runs: start one,
// which holds the element until there is sound
hear('play', () => { if (dc && !dc.player) playElement() })
hear('pause', syncPlayIcon)
for (const type of ['play', 'pause']) hear(type, () => { restSoon(); drawSounds() })
for (const type of ['play', 'pause', 'seeked', 'ratechange']) hear(type, () => RD.mounted?.sound()) // the bar under an open book
hear('seeked', () => { savePlace(); if (dk?.book) lib.flush(); drawTime(); mediaPosition() })
hear('pause', () => { savePlace(); drawTime(); mediaPosition() })
hear('pause', () => {
  heardAt = 0; sleeper.pause()
  if (heldPause()) return // the converter waits for sound: not the listener's pause (a fading timer keeps its volume)
  if (!dk?.book || !S.play || S.play.from != null) return
  pausedAt = Date.now()
  decks.level = 1
  // the next device should find this place now, not in a minute
  lib.flush().then(() => sync.flush()).catch(() => {})
})
// the page of the book in the dock shows whether it plays
for (const ev of ['play', 'pause']) hear(ev, () => { const r = pageRoute(); if (r.view === 'book' && r.id === dk?.book?.b.id) refreshSection() })
for (const ev of ['play', 'ratechange', 'loadedmetadata']) hear(ev, mediaPosition)
// Out of sight, a page may be closed without another word: what waits to be written goes now, and only if something waits.
const leaving = () => { RD.mounted?.leave(); bookMarks.leave(); if (dk?.book) savePlace(); if (!lib.keepLate()) lib.flush() }
addEventListener('visibilitychange', () => { if (document.hidden) leaving() })
addEventListener('pagehide', () => { leaving(); RD.sign.off() })

/* ---- the viewing lease: through the bridge, a streamed file is fetched only while a page watches it ---- */
// js/viewing.js decides; this gathers the theater and the dock. One random client id per page load.
const VW = { client: newClientId(), paused: new Map() }
VW.sender = createLeaseSender({ send: lease => engine.viewing(VW.client, lease) })
function viewingPlayers () {
  const now = Date.now(); const hidden = document.hidden; const out = []
  if (tv && (tv.kind === 'video' || tv.kind === 'audio')) {
    const v = tv.video
    const { playing, ended } = playerState({ hasVideo: !!v, paused: v?.paused, ended: v?.ended, phase: tv.phase, fixing: tv.fixing, holding: tv.player?.holding && !tv.player.closed })
    out.push({ hash: tv.hash, idx: tv.idx, playing, ended, hidden, pausedFor: pausedFor(VW.paused, `t:${tv.hash}:${tv.idx}`, playing, now) })
  }
  const file = dockFile(S)
  if (file) {
    const playing = dockOn() || !audio.currentSrc // a track still being fetched (or converted) counts as playing
    out.push({ ...file, playing, ended: audio.ended, hidden, pausedFor: pausedFor(VW.paused, `a:${file.hash}:${file.idx}`, playing, now) })
  }
  return out
}
// The open title's page, while this page is in sight: never a torrent this library does not hold (acts)
// And after it, near its end, the song that follows the one that plays, so that its beginning is there in time.
function viewingNext () {
  const v = pageRoute().view
  const song = dockOn() && songNear({ at: audio.currentTime, duration: audio.duration, rate: audio.playbackRate }) && songAfter()
  return [...(!document.hidden && (v === 'movie' || v === 'show') ? S.next : []), ...(song ? [song] : [])].filter(x => !netOf(x.h) || (heldNet(x.h) && chosenNet(x.h, x.i)))
}
const nowLine = channelFor(window, 'now')
let away = false // the app's screen is gone; document.hidden stays false while something plays
const tellNow = nowLine && createNow(nowLine, { pause: () => rest(), stop: () => rest(true), play: playOn, leave: () => { away = true; fader.end(); decks.drop(); keepPlaces(); updateViewing(); lookStage() }, seen: () => { away = false; lookStage() } })
// The user's pause and stop in the app's notification: also a film or a song that is still being fetched, held or converted must not
// begin. After a pause a song on its way arrives without playing, also beside a film that is played on; a stop ends its coming.
let restedAt = 0
function rest (stop = false) {
  if (tv) {
    tv.wantPlay = false
    if (tv.seek) tv.seek.resume = false
    if (tv.player && !tv.player.closed) tv.player.pause()
    tv.video?.pause()
    if (tv.upnext) { tv.upnext = null; drawUpNext(tv) }
  }
  if (stop && S.opening) cancelOpening()
  else if (S.opening) { DO.hold(S, true); renderDock() }
  restedAt = audioAsk
  pauseAudio()
  updateViewing()
}
const inTheater = () => !!tv && (tv.kind === 'video' || tv.kind === 'audio')
function goingOn () {
  const v = tv?.video
  return toldOf({
    opening: S.opening,
    film: inTheater() ? { failed: !!tv.error, phase: tv.phase, wantPlay: tv.wantPlay, seek: tv.seek, player: tv.player && !tv.player.closed ? tv.player : null, paused: v?.paused, ended: v?.ended } : null,
    dock: S.play ? { on: dockOn(), failed: dc?.fx?.phase === 'failed', ended: audio.ended } : null
  })
}
function playOn () {
  const { on } = goingOn()
  if (on === 'opening') playComing()
  else if (on === 'dock') playElement()
  else if (on !== 'film') return
  else if (tv.video) tv.video.play().catch(() => {}) // one that is not ready remembers it
  else tv.wantPlay = true
  updateViewing()
}
function keepPlaces () {
  const v = tv?.video
  if (v && v.currentTime > 0 && isFinite(v.duration)) lib.setProgress(tv.hash, tv.idx, v.currentTime, v.duration)
  savePlace(); lib.flush()
}
function updateViewing () {
  tidyNext()
  const { playing, held: waits } = goingOn()
  tellNow?.(playing, (tv?.video?.currentTime || 0) + (audio.currentTime || 0), waits)
  if (engine.mode !== 'bridge') return
  const { held } = decks // the other element reads it already
  const book = RD.hash && !document.hidden ? [{ hash: RD.hash, idx: RD.idx, playing: true }] : [] // stays on the disk while it is read
  VW.sender.update(leaseFor([...viewingPlayers(), ...book, ...(held ? [{ hash: held.h, idx: held.i, playing: true }] : [])], viewingNext()))
}
// the heartbeat, the 5-minute pause and a send that failed are looked at here; the sender sends only what is due
setInterval(updateViewing, 5000)
for (const ev of ['play', 'pause', 'ended']) hear(ev, () => updateViewing())
addEventListener('visibilitychange', () => { VW.sender.back(document.hidden); updateViewing() })
// Which page holds one of the bridge's few connections (bridge-wait.js): one in sight, one that plays or saves, one a phone controls.
engine.busyWhen(() => PAD.host != null || S.saving.size > 0 || S.dl.size > 0 || handing() || viewingPlayers().some(p => p.playing && !p.ended))
setInterval(engine.settle, 1000) // playing in a tab out of sight began or ended
setInterval(engine.touch, TOUCH_MS) // one out of sight, without a connection, still says that it is there
addEventListener('visibilitychange', () => { engine.settle(); if (!document.hidden && engine.mode === 'bridge') refreshCache() })
// Kept aside by the browser to go back to: nothing may stay open, but the stream of a page whose file the browser still saves.
// A page that played or was reading starts over when it
// comes back, as it does where the browser keeps none (the place in a film or book is saved); any other goes on.
let startOver = false
addEventListener('pagehide', ev => { if (ev.persisted) startOver = !!(engine.putAway(engine.mode === 'bridge' && handing()) || (engine.mode === 'bridge' && (tv || S.play))) })
addEventListener('pageshow', ev => {
  VW.sender.back()
  if (!ev.persisted) { updateViewing(); return }
  if (startOver) { location.reload(); return }
  engine.comeBack(); updateViewing(); if (engine.mode === 'bridge') refreshCache()
})
addEventListener('pagehide', () => {
  if (engine.mode === 'bridge' && VW.sender.holds()) engine.releaseViewing(VW.client)
  VW.sender.released()
})
hear('ended', () => { if (S.play) { if (backHere()) heardBack.settle(); lib.setProgress(S.play.hash, S.play.idx, audio.duration, audio.duration); if (backHere()) heardBack.saved(); if (!nextInBook()) { const song = songNow(); if (song && decks.fading) { if (!song.loading) fader.over() } else if (song) stepSong('end', song); else stepAudio(1, true) } } })
// The next file of a book follows from its beginning, wherever it was left some other time.
function nextInBook () {
  if (!dk?.book) return false
  const { chapters, at } = dk.book
  if (at + 1 >= chapters.length) bookOver()
  else if (chosenNet(chapters[at + 1].ref.h, chapters[at + 1].ref.i)) playBookAt(chapters, at + 1, 0, { alone: true })
  else toast(NET_TEXT.press)
  return true
}
let audioGuard = createStreamGuard()
// The stream stopped delivering: load it again where it was, at the same speed.
async function reloadAudio (delay = 0) {
  if (dc) return // the silent stand-in is in memory: a converted file's reads are retried by the converter
  const was = audio.currentTime; const ask = audioAsk; const playing = !audio.paused
  let at = audio.readyState ? was : audioGuard.place // nothing loaded: the element has lost its place
  const { hash, idx } = S.play
  const f = S.live.get(hash)?.files?.[idx]
  if (!f) return
  console.warn('stream lost: loading it again at', at)
  await sleep(0)
  const byBrowser = playing && audio.paused // some browsers pause an element that fails
  await sleep(delay)
  await engine.readyToStream().catch(() => {})
  if (ask !== audioAsk || !S.play) return
  if (audio.currentTime !== was) at = audio.currentTime // a seek, pause or speed chosen while waiting wins
  const go = byBrowser || !audio.paused; const rate = audio.playbackRate
  // not loaded once yet: playAudio's own handler still waits, and knows where this play starts
  if (S.play.from == null) audio.onloadedmetadata = () => { audio.onloadedmetadata = null; audio.currentTime = at }
  audio.src = f.streamURL
  audio.playbackRate = rate
  if (go) audio.play().catch(() => {})
}
setInterval(() => { if (S.play && !heldFor(dlSnap(), S.play.hash, S.play.idx) && audioGuard.sample({ t: audio.currentTime, playing: !audio.paused && !audio.ended && !audio.seeking && !audio.error, now: Date.now() })) reloadAudio() }, 1000)
hear('error', () => {
  if (dud) return void dud(false)
  fader.end()
  if (!S.play || dc) return // a converted file's stand-in is in memory; the converter reports its own failures
  if (netSong(S.play.hash) && !songWhole(S.play.hash, S.play.idx)) return void netFailed(S.play)
  audioFailed()
})
function audioFailed () {
  const wait = audioGuard.error()
  if (wait != null) return void reloadAudio(wait)
  const t = S.live.get(S.play.hash)
  // never played here: most likely a format this browser cannot decode (an unusual codec in a common
  // container), so convert it, once
  if (t?.files?.[S.play.idx] && convertOnError({ code: audio.error?.code, played: audioGuard.played, converted: S.play.converted })) {
    S.play.converted = true
    const at = audio.readyState ? audio.currentTime : null
    // playAudio's handler has run already: keep the place it chose
    if (at != null && S.play.from == null) audio.onloadedmetadata = () => { audio.onloadedmetadata = null; audio.currentTime = at }
    console.warn('this browser cannot play it: converting', audio.error?.message || '')
    return void dockConvert(t, S.play.idx, !S.play.hold)
  }
  S.broke = key(S.play.hash, S.play.idx)
  RD.mounted?.sound()
  toast(audioGuard.played ? 'Playback stopped: the file can no longer be read.' : 'This browser cannot play that audio format. Download it instead.', 'bad')
}
let audioSaved = 0
hear('timeupdate', () => {
  if (!dk || !S.play) return
  drawTime()
  if (dk.book && !audio.paused && S.play.from == null) tickBook()
  if (dk.book) { if (Date.now() - audioSaved > 5000) savePlace() } else if (Date.now() - audioSaved > 5000) { audioSaved = Date.now(); lib.setProgress(S.play.hash, S.play.idx, audio.currentTime, audio.duration) }
})

/* --------------------------------------------------------------- downloading */

const handed = handOvers()
const handedHere = new Set() // the same without the bridge: torrents of this page
const handing = () => handed.waits(h => engine.liveStats(h)?.files, C.state?.cache?.persistent === true, Date.now())
async function saveFile (hash, idx, dirHandle) {
  const k = key(hash, idx)
  if (S.dl.has(k)) { S.dl.get(k).abort.abort(); return }
  const why = notFetched(hash)
  if (why) { toast(why); return false }
  if (meetsChoice(() => saveFile(hash, idx, dirHandle))) return false
  started(hash, idx) // download is a press for this file
  S.saving.set(hash, (S.saving.get(hash) || 0) + 1) // from the press on: nothing else lets go of the torrent while it connects
  try { return await saveNow(hash, idx, dirHandle) } finally {
    const n = S.saving.get(hash) - 1
    if (n) S.saving.set(hash, n); else S.saving.delete(hash)
  }
}
async function saveNow (hash, idx, dirHandle) {
  const k = key(hash, idx)
  const t = await connect(hash).catch(() => null)
  try { if (!t) throw new Error('no torrent'); await whenReady(t) } catch {
    if (!t?.__failed) toast('Could not connect to download.', 'bad') // else its error was just shown
    return false
  }
  const f = t.files[idx]
  if (saver) {
    const st = { written: 0, total: f.length, abort: new AbortController() }
    S.dl.set(k, st)
    try {
      const done = await saver.file({ hash, index: idx, name: f.name }, { started: () => toast(HOST_TEXT.saving(f.name)), progress: n => { st.written = n }, signal: st.abort.signal })
      if (done) toast(HOST_TEXT.saved(f.name)); else if (st.abort.signal.aborted) toast('Download cancelled.') // else the user went back
    } catch (err) { toast(saveFailed(err), 'bad') } finally { S.dl.delete(k) }
    return
  }
  if (!fsa && !dirHandle) {
    // No File System Access API (Firefox/Safari): hand the stream URL to the browser's download manager.
    const a = h('a', { href: f.downloadURL || f.streamURL, download: f.name }); document.body.append(a); a.click(); a.remove()
    if (engine.mode === 'bridge') handed.add(hash, idx, f.length, Date.now()); else handedHere.add(hash)
    toast('Download started.')
    return
  }
  try {
    let handle
    if (dirHandle) {
      const segs = f.path.split('/'); let d = dirHandle
      for (const s of segs.slice(0, -1)) d = await d.getDirectoryHandle(s, { create: true })
      handle = await d.getFileHandle(segs.at(-1), { create: true })
    } else handle = await window.showSaveFilePicker({ suggestedName: f.name })
    const w = await handle.createWritable()
    const st = { written: 0, total: f.length, abort: new AbortController() }
    S.dl.set(k, st)
    toast(`Saving ${f.name}… (press download again to cancel)`)
    const counter = new TransformStream({ transform (c, ctl) { st.written += c.length; ctl.enqueue(c) } })
    await f.stream().pipeThrough(counter).pipeTo(w, { signal: st.abort.signal })
    toast(`Saved ${f.name}`)
  } catch (err) {
    if (err.name === 'AbortError' && !S.dl.has(k)) return // picker dismissed
    if (err.name === 'SecurityError' && !dirHandle && !S.dl.has(k)) return void toast('Press download again.') // the picker wants a new press after the choice
    toast(err.name === 'AbortError' ? 'Download cancelled.' : 'Save failed: ' + (err.message || err), err.name === 'AbortError' ? '' : 'bad')
  } finally { S.dl.delete(k) }
}

async function saveAll (hash) {
  const why = notFetched(hash)
  if (why) return toast(why)
  if (meetsChoice(() => saveAll(hash))) return // asked before the folder is
  let dir
  // after the choice the browser may want a new press for its folder picker
  try { dir = await window.showDirectoryPicker({ mode: 'readwrite' }) } catch (e) { if (e.name === 'SecurityError') toast('Press “save all” again.'); return }
  const e = lib.get(hash)
  toast(`Saving ${e.files.length} files…`)
  for (let i = 0; i < e.files.length; i++) if (await saveFile(hash, i, dir) === false) return // no connection: said once
  toast('All files saved.')
}

/* -------------------------------------------------------------------- share */

// A book's page: the link is the torrent's, as for a recording, and may open a book of it at this browser's place.
function shareBook (b, hash) {
  const text = b.texts?.find(t => !remoteOnly([t.ref]) && sharePlace(readAt(t.ref.h, t.ref.i)))
  return text ? openShare(text.ref.h, text.ref.i, 0, { hash, on: !b.forms.listen }) : openShare(hash, null)
}

// bare: { hash, on }, the link without the place, and whether the place is ticked at first
async function openShare (hash, idx, time = 0, bare = null) {
  if (netOf(hash)) return NETWORKS_OFFERED ? shareNetLink(hash, idx) : toast(NET_TEXT.share)
  // an ebook's time field is this browser's own place in it, in characters (docs/books.md)
  const place = idx != null ? sharePlace(readAt(hash, idx)) : 0
  if (place) time = place
  const e = lib.get(hash) || {}
  const playable = x => (x.files || []).some(f => f.m.kind === 'video' || f.m.kind === 'audio')
  const state = { play: idx != null || playable(e), time: time > 0 && (bare?.on ?? true) }
  const url = h('input', { class: 'url', readonly: true, onfocus: ev => ev.target.select() })
  const info = h('span', {})
  const refresh = async () => {
    const without = bare && !state.time
    const h2 = without ? bare.hash : hash
    const x = without ? lib.get(h2) || {} : e
    const link = await makeShareUrl({ hash: h2, name: state.name ? x.n || '' : '', trackers: shareTrackers(x.tr), file: without ? null : idx, play: without ? state.play && playable(x) : state.play, time: state.time ? time : 0 }, HOST ? linkBase(location, C.state?.site) : undefined)
    url.value = link; info.textContent = `${link.length} characters`
  }
  const opt = (label, hint, prop, disabled) => h('label', { class: 'opt' },
    h('input', { type: 'checkbox', checked: state[prop], disabled, onchange: ev => { state[prop] = ev.target.checked; refresh() } }), label, ' ', h('small', {}, hint))
  const close = modal(
    h('h3', {}, 'Share'), h('p', {}, idx != null ? (e.files?.[idx]?.m.label || 'This file') : (e.n || 'This torrent')),
    url,
    opt(place ? 'Open the book' : 'Play on open', '', 'play'),
    time > 0 && opt(place ? 'Start at your place' : 'Start at ' + fmtTime(time), '', 'time'),
    e.n && opt('Include the name', 'longer link; the name loads from peers anyway', 'name'),
    h('div', { class: 'foot' }, info, h('div', { class: 'ract' },
      h('button', { class: 'btn sec sm', type: 'button', onclick: () => { navigator.clipboard.writeText(sourceOf({ h: hash, n: e.n, ...copyOf(e.tr, cacheTorrent(hash)?.magnet) }).magnet); toast('Magnet link copied') } }, 'Copy magnet'),
      h('button', { class: 'btn sm', type: 'button', onclick: async () => { await navigator.clipboard.writeText(url.value); toast('Link copied'); close() } }, 'Copy link'))))
  await refresh()
  url.focus(); url.select()
}

// What came from a network is shared by that network's own link, which the bridge alone writes: no magnet, no tracker.
async function shareNetLink (hash, idx) {
  if (engine.mode !== 'bridge') return toast(NL_TEXT.noBridge)
  let r
  try { r = await engine.networks.linkOf(hash, idx) } catch (err) { return toast(noLinkWords(err), 'bad') }
  const name = (await netFacts()).drivers?.find(d => d.id === r.network)?.name || r.network
  const url = h('input', { class: 'url', readonly: true, value: netShareUrl(r.link, HOST ? linkBase(location, C.state?.site) : location.href), 'aria-label': 'Link', onfocus: ev => ev.target.select() })
  const e = lib.get(hash) || {}
  const copy = (text, done) => async () => { try { await navigator.clipboard.writeText(text); toast(done) } catch { toast('Could not copy. Select the text instead.', 'bad') } }
  const close = modal(
    h('h3', {}, 'Share'), h('p', { dir: 'auto' }, idx != null ? (e.files?.[idx]?.m.label || r.name) : (e.n || r.name)),
    url,
    r.from && h('p', { class: 'small', dir: 'auto' }, NL_TEXT.names(r.from)),
    h('div', { class: 'foot wraps' }, h('button', { class: 'btn sm sec', type: 'button', onclick: () => close() }, NL_TEXT.close), h('span', { class: 'acts' },
      h('button', { class: 'btn sec sm', type: 'button', data: { k: 'nl-own' }, onclick: copy(r.link, NL_TEXT.copied) }, NL_TEXT.copy(name)),
      h('button', { class: 'btn sm', type: 'button', data: { k: 'nl-web' }, onclick: copy(url.value, NL_TEXT.copied) }, 'Copy link'))))
  url.focus(); url.select()
}

/* ---------------------------------------------------------------- open input */

$('#btn-open').addEventListener('click', () => {
  const input = h('input', { class: 'url plain', placeholder: 'magnet:?xt=urn:btih:…', 'aria-label': 'Magnet link or info-hash', data: { pad: 'no' } })
  const go = () => { const v = input.value; close(); if (v.trim()) openInput(v) }
  const close = modal(h('h3', {}, 'Open'), h('p', {}, 'Magnet link, info-hash or .torrent file.'), input,
    h('div', { class: 'foot', data: { pad: 'no' } }, h('button', { class: 'btn sec sm', type: 'button', onclick: () => { close(); chooseFile() } }, 'choose file'), h('button', { class: 'btn sm', type: 'button', onclick: go }, 'open')))
  // preventDefault: closing the dialog hands focus back to the button that opened it, and the
  // browser would deliver this Enter's keypress there and open the dialog again
  input.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); go() } })
  input.focus()
})
$('#file-input').addEventListener('change', ev => { const f = ev.target.files[0]; ev.target.value = ''; if (f) openTorrentFile(f) })

addEventListener('paste', ev => {
  if (/input|textarea/i.test(ev.target.tagName)) return
  const libs = [...(ev.clipboardData?.files || [])].filter(f => fileKind(f.name) === 'library')
  if (libs.length) { ev.preventDefault(); openLibraryFiles(libs); return }
  const text = ev.clipboardData?.getData('text') || ''
  if (/^magnet:/i.test(text.trim())) { ev.preventDefault(); openInput(text); return }
  const link = linkIn(text)
  if (link && link.kind !== 'bad') { ev.preventDefault(); openLink(link) }
})
let dragDepth = 0
addEventListener('dragenter', ev => { ev.preventDefault(); dragDepth++; $('#drop').hidden = false })
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#drop').hidden = true } })
addEventListener('dragover', ev => ev.preventDefault())
addEventListener('drop', ev => {
  ev.preventDefault(); dragDepth = 0; $('#drop').hidden = true
  document.querySelector('.iodrop.over')?.classList.remove('over')
  const files = [...(ev.dataTransfer?.files || [])]
  const file = files.find(f => fileKind(f.name) === 'torrent')
  if (file) return openTorrentFile(file)
  const zip = files.find(f => fileKind(f.name) === 'plugin')
  if (zip && PL.host) return addZip(zip)
  const libs = files.filter(f => fileKind(f.name) === 'library')
  if (libs.length) return openLibraryFiles(libs)
  const text = ev.dataTransfer?.getData('text/plain') || ev.dataTransfer?.getData('text/uri-list') || ''
  if (text) openInput(text)
})

/* ------------------------------------------------------------------- plugins */
// Plugins (PLUGINS.md): untrusted code in a sandboxed frame's worker, reached only through the API
// table in plugin-api.js. What this section decides lives in the plugin-*.js modules; this is the
// glue to the page. A plugin that fails never stops the page: every call into one is caught here.

const PL = {
  host: null,
  store: null,
  rev: 0, // bumps when what plugins contribute changes (the catalog depends on claims)
  contrib: { tabs: [], search: [], media: [], actions: [], visuals: [] },
  repos: [], // [{ address, repo, list, error, loading, commit }]
  offers: [], // packages on the bridge's disk not installed here
  looking: null, // the id a review of a hint is looking for
  hinted: '', // hintsSig as last drawn
  gone: [], // installed here, removed from the bridge's disk elsewhere
  sync: { agreed: {}, removed: {} },
  failed: null, // { title, errors } of the last refused package
  results: new Map(), // `${pid}|${provider}|${text}` -> { pages, more, page, err, loading }
  activation: createActivation(), // a press in a plugin's own UI: one visible call (plugin-api.js)
  pictures: pictureStore(u => URL.revokeObjectURL(u)), // the pictures of the plugin tab that is open (plugin-page.js)
  usage: new Map(),
  panel: null // the open player panel (openPanel)
}
const pluginName = pid => PL.host?.get(pid)?.rec.name || pid

const PLUGIN_LIMITERS = new Map() // plugin id -> its one rate limiter (plugin-api.js)
const PLUGIN_HEALTH = new Map() // plugin id -> its one stream health budget (plugin-api.js)
const PLUGIN_RETURNED = createReturned() // what each plugin listed this session: the torrents mote.health.check may ask about
function pluginDeps () {
  return {
    limiters: PLUGIN_LIMITERS,
    healthBudgets: PLUGIN_HEALTH,
    networks: NETS,
    proxy: PROXIES,
    // warm and keep: whole or chosen on the disk; play also what the user started here himself
    asksFirst: (hh, i, use) => !!netOf(hh) && !(use === 'play' ? chosenNet(hh, i) : chosenFile(fileCache(hh, i))),
    returned: PLUGIN_RETURNED,
    health: healthForPlugins,
    now: Date.now,
    parse: (text, mime) => new DOMParser().parseFromString(text, mime),
    store: PL.store,
    net: { bridge: () => engine.mode === 'bridge' && C.state?.fetch === true ? bridgePlugins.fetch : null, fetch: goDirect },
    lib: {
      get: hh => lib.get(hh),
      all: () => lib.all(),
      search: text => [...new Set(lib.search(text).hits.map(x => x.h))],
      loadDetail: hh => lib.loadDetail(hh),
      // magnet: already reduced (plugin-page.js reduceMagnet): hash, plain name, known trackers (and, with
      // the `trackers` permission, its own on its declared hosts) only
      add: (magnet, name, pid, fields = null) => {
        const m = parseMagnet(magnet)
        if (!m) return null
        if (lib.has(m.hash)) return { h: m.hash, added: false } // never touched: no trackers merged in
        if (refusedNew(m.hash)) throw new Error(NET_TEXT.state)
        lib.upsert(m.hash, { n: name || m.name, tr: libraryTrackers([], m.trackers), by: pid })
        noteTold(m.hash, pluginTold(m))
        keepSupplied(m.hash, pid, fields)
        return { h: m.hash, added: true }
      },
      annotate: (hh, pid, v) => { if (!lib.setAnnotation(hh, pid, v)) throw new Error('the note was not kept (too large, or too many plugins left notes on this item)') }
    },
    // a network's own link from a plugin that names a network: the card, for one of those, and no answer at all.
    // -> what hands it in, or null: a link this plugin cannot hand in
    netHand: (link, pid) => {
      const own = NETWORKS_OFFERED && netLink(link)
      const nets = own && netLink(own, netSchemes()) && PL.host?.get(pid)?.rec.manifest.networks?.map(n => n.id)
      return nets?.length ? () => { NETCARD.open(own, { nets }) } : null
    },
    open: async (magnet, pid) => { const ok = await openFromPlugin(magnet, pid); if (ok === null) throw new Error(NET_TEXT.state); return ok },
    player: {
      state: () => S.play ? { playing: { h: S.play.hash, i: S.play.idx, at: audio.currentTime || 0, duration: isFinite(audio.duration) ? audio.duration : null, paused: audio.paused, rate: audio.playbackRate } } : { playing: null },
      play: ({ h: hh, i, at, rate }) => {
        if (at != null) S.exact.set(key(hh, i), at)
        if (rate != null) S.rate.set(key(hh, i), rate)
        openFile(hh, i)
        return true
      },
      pause: () => { pauseAudio(); return true },
      resume: () => { if (!S.play && !S.opening?.held) return false; resumeDock(); return true },
      seek: t => { if (!S.play) return false; audio.currentTime = t; return true },
      rate: r => { setRate(r); return true },
      // a song that came back after a reload is not playing: a plugin does not start it
      next: () => { if (S.kept) return false; stepAudio(1, true); return !!(S.play || SB) },
      prev: () => { if (S.kept) return false; stepAudio(-1, true); return !!(S.play || SB) },
      subtitles: {
        current: () => tv?.kind === 'video' ? { h: tv.hash, i: tv.idx } : null,
        set: (pid, track) => tv.tracks.set(pid, track), // checked against current() in the same turn (plugin-api.js)
        offset: (pid, s) => !!tv?.tracks.offset(pid, s),
        clear: pid => { tv?.tracks.clear(pid) }
      }
    },
    cache: {
      state: hh => {
        const t = cacheTorrent(hh)
        if (!t) return { bridge: engine.mode === 'bridge', files: [] }
        return { bridge: true, files: t.files.map((f, i) => ({ i, ...fileState(f, liveOf(hh)?.files?.[i] ?? null) })) }
      },
      // errors go back to the plugin (plugin-api.js), never as a toast of the page's own
      mode: async (hh, i, m) => {
        if (engine.mode !== 'bridge') throw new Error('warming and keeping need the bridge')
        const why = notFetched(hh)
        if (why) throw new Error(why)
        try { putTorrent(await engine.setMode(hh, i, m)) } catch (e) { throw new Error(bridgeError(e.status, e.message), { cause: e }) }
        await C.loading
        await refreshCache()
        afterCacheChange()
        return true
      }
    },
    activation: PL.activation,
    ui: {
      route: () => pageRoute(),
      toast: (pid, text) => toast(pluginName(pid) + ': ' + text),
      refresh: pid => { const r = pageRoute(); if (r.view === 'plugin' && r.pid === pid) route(); if (PL.panel?.pid === pid) drawPanel(PL.panel) },
      navigate: (pid, path) => {
        const r = pageRoute()
        const tab = r.view === 'plugin' && r.pid === pid ? r.tab : PL.contrib.tabs.find(t => t.pid === pid)?.id
        if (!tab) throw new Error('the plugin has no tab to show')
        location.hash = href.plugin(pid, tab, path)
        return true
      }
    }
  }
}

// pmeta keys are deleted when empty, so removing the last plugin or repository leaves nothing behind
const emptyMeta = v => Array.isArray(v) ? !v.length : !Object.keys(v.agreed).length && !Object.keys(v.removed).length
const saveMeta = (k, v) => emptyMeta(v) ? PL.store.meta.delete(k) : PL.store.meta.set(k, v)

// A link from a plugin (search result, view action, mote.open), after a press: reduced to hash, plain
// name and known trackers; an existing library item is opened as it is, a new one remembers the plugin.
async function openFromPlugin (link, pid, fields = null, still = () => true) {
  const r = await reduceLink(link, rulesOf(pid))
  if (!still()) return null
  if (!r) return false
  if (refusedNew(r.hash)) return null // said already
  if (!lib.has(r.hash)) { lib.upsert(r.hash, { n: r.name || undefined, tr: libraryTrackers([], r.trackers), by: pid }); noteTold(r.hash, pluginTold(r)); keepSupplied(r.hash, pid, fields) }
  // opened from a shelf: the torrent's page, which says when nobody is there, leads back to it
  const at = pageRoute()
  S.shelf = at.view === 'plugin' ? { hash: r.hash, from: pageHash(), label: PL.contrib.tabs.find(t => t.pid === at.pid && t.id === at.tab)?.label || 'back' } : null
  lib.touch(r.hash)
  const target = '#/t/' + r.hash
  if (location.hash === target) { PT.arrived = true; route() } else location.hash = target
  return true
}

// A new library item from a result with standard fields: the fields the library keeps go on the item
// as the plugin's note ({ md }, at most 4 KiB; what does not fit is left out, plugin-sources.js).
function keepSupplied (hash, pid, fields) {
  if (!fields) return
  const { note } = supplied(fields)
  if (Object.keys(note.md).length) lib.setAnnotation(hash, pid, note)
}
// A result from a source, after the user pressed open or add: completed by its detail requests when
// the listing had no info-hash, then reduced like any plugin link (hash, plain name, known trackers).
const rulesOf = pid => linkRules(PL.host?.get(pid)?.rec.granted)
async function sourceResult (pid, x, provider) {
  let fields = x.fields
  if (!x.hash) fields = await PL.host.call(pid, 'resolve', [{ provider, fields: x.fields }])
  const link = sourceLink(fields, rulesOf(pid))
  if (!link) throw new Error('no torrent for this result')
  return { magnet: link.magnet, fields }
}
const sharingOf = createSharing({
  known: hash => { const e = HL.cache.get(hash); return e && e.facts.state !== 'pending' ? e.facts.s ?? null : undefined },
  check: async hash => { if (!await healthForPlugins.available()) throw new Error('off'); await healthForPlugins.check([hash]) }
})
const pageActions = {
  // a tab of shelves got another one: drawn again only while it is still the one on screen
  changed: (pid, tab) => { const r = pageRoute(); if (r.view === 'plugin' && r.pid === pid && r.tab === tab) showPluginTab(r) },
  // a search in the tab: its words are the address, so back and a reload find it again
  words: (pid, tab, q) => { const to = href.plugin(pid, tab, '', q); if (location.hash !== to) location.hash = to; else pageActions.changed(pid, tab) },
  posters: () => mediaOn(),
  bridge: () => engine.mode === 'bridge' && C.state?.fetch === true,
  // asked of the bridge once per torrent, only for a plugin the user gave "health" to. The bridge asks the public
  // trackers: of a torrent that has trackers of its own they know nothing, and "nobody" would be wrong.
  sharing: (fields, pid, tab) => {
    const hash = fields.infoHash
    if (engine.mode !== 'bridge' || HL.on === false || !holdsHealth(PL.host.get(pid)?.rec.granted) || carriesOwn(sourceLink(fields, rulesOf(pid)))) return null
    return sharingOf(hash, () => pageActions.changed(pid, tab))
  },
  // as a share link that says play: it starts as soon as its files are known
  play: (fields, pid) => { S.autoplay = { hash: fields.infoHash, idx: null }; return pageActions.open(fields, pid) },
  open: async (fields, pid) => { const link = sourceLink(fields, rulesOf(pid)); return openedOr(!!link && await openFromPlugin(link.magnet, pid, fields), 'no torrent for this item') },
  add: (fields, pid) => {
    const link = sourceLink(fields, rulesOf(pid))
    if (!link) throw new Error('no torrent for this item')
    const r = pluginDeps().lib.add(link.magnet, fields.title, pid, fields)
    toast(r?.added ? 'Added to the library' : 'Already in the library')
    meetsAdd()
    return true
  }
}

// Pictures named by a plugin (plugin-view.js leaves https ones as data-psrc). Through the bridge when it
// fetches (no cookies exist there, the declared hosts go along), else fetched here (plugin-page.js IMAGE_FETCH),
// never handed to the element: no cookies, no redirects. At most IMAGE_LIMITS.perView per screen. A screen drawn
// again keeps what was fetched (pictureStore); the blob: URLs are freed when the tab or panel closes, or when a
// search's results are dropped.
function fillPluginImages (root, pid, store = PL.pictures, owner = null) {
  store.begin(owner)
  const hosts = PL.host?.get(pid)?.rec.granted.hosts || []
  const viaBridge = engine.mode === 'bridge' && C.state?.fetch === true
  const load = async url => {
    const pic = await pictureAnswer(await (viaBridge ? bridgePlugins.fetch({ url, maxBytes: IMAGE_LIMITS.bytes, timeoutMs: 15000, hosts }) : goDirect(url, IMAGE_FETCH)), { bridge: viaBridge }) // status and type first, then at most the limit is read
    return pic && URL.createObjectURL(new Blob([pic.bytes], { type: pic.type }))
  }
  ;[...root.querySelectorAll('img[data-psrc]')].forEach((img, n) => {
    const url = img.dataset.psrc
    delete img.dataset.psrc
    if (n >= IMAGE_LIMITS.perView) return img.remove()
    // a site that does not allow cross-origin use shows no picture rather than a broken one
    img.addEventListener('error', () => { img.hidden = true }, { once: true })
    store.get(url, () => load(url)).then(b => { if (b) img.src = b }, () => { if (!viaBridge) img.hidden = true })
  })
  store.end()
}

/* ---- what a book is about: summary, author, year (bookinfo.js) ---- */

const infoOn = () => lib.pref('bookinfo') !== 0
async function startBookInfo (backend) {
  const at = fn => (...a) => backend[fn](BOOK_STORE, ...a)
  BI.info = createBookInfo({
    get: url => httpGet(url, (u, i) => fetch(u, i)),
    cover: async url => {
      const res = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20000) })
      // busy or down is not "there is none": that would be remembered for good
      if (res.status !== 200 && res.status !== 404) throw new Error('answered ' + res.status)
      const pic = await readImage(res)
      return pic && thumbnail(new Blob([pic.bytes], { type: pic.type }), 320, 0.75)
    },
    store: backend && { get: at('get'), put: at('put'), del: at('del'), keys: at('keys') },
    enabled: () => infoOn() && navigator.onLine,
    onChange: infoArrived,
    onSettle: id => lookupSettled('book', id)
  })
  await BI.info.load()
  BI.rev++
}
// Something was found: the book's own page shows it at once, a grid of tiles every few seconds.
function infoArrived (id) {
  BI.rev++
  const r = pageRoute()
  if (r.view === 'book' ? r.id !== id : !['home', 'audiobooks'].includes(r.view)) return
  clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => { BI.drawn = Date.now(); refreshSection() }, r.view === 'book' ? 100 : Math.max(300, BI.drawn + 5000 - Date.now()))
}
function wantInfo () {
  if (BI.timer || !BI.info || !infoOn()) return
  BI.timer = setTimeout(() => {
    BI.timer = null
    const { books } = localCat()
    BI.info.prune(new Set(books.map(b => b.id)))
    BI.info.want(books, { unknownAuthor: UNKNOWN_AUTHOR })
    const r = pageRoute()
    if (r.view === 'book') BI.info.first(r.id)
  }, 3000)
}

/* ---- what a film, show or album is: summary, genre, a picture (mediainfo.js) ---- */

const mediaOn = () => lib.pref('mediainfo') !== 0
async function startMediaInfo (backend) {
  const at = fn => (...a) => backend[fn](MEDIA_STORE, ...a)
  MI.info = createMediaInfo({
    ...mediaReaders(),
    store: backend && { get: at('get'), put: at('put'), del: at('del'), keys: at('keys') },
    onChange: mediaArrived,
    onSettle: lookupSettled
  })
  await MI.info.load()
  MI.rev++
}
/** How a looked-up record and its picture are fetched: for the library's details, and for the search's (kept nowhere). */
function mediaReaders () {
  return {
    get: url => httpGet(url, (u, i) => fetch(u, i), MEDIA_LIMITS),
    art: async url => {
      const res = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(MEDIA_LIMITS.timeoutMs) })
      // busy or down is not "there is none": that would be remembered for good
      if (res.status !== 200 && res.status !== 404) throw new Error('answered ' + res.status)
      const pic = await readImage(res)
      return pic && thumbnail(new Blob([pic.bytes], { type: pic.type }), 320, 0.75)
    },
    enabled: () => mediaOn() && navigator.onLine
  }
}
// Something was found: the item's own page shows it at once, a grid of tiles every few seconds.
function mediaArrived (kind, id) {
  MI.rev++
  const r = pageRoute()
  if (r.view === kind ? r.id !== id : !['home', 'movies', 'collection', 'shows', 'music', 'artist'].includes(r.view)) return
  clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => { MI.drawn = Date.now(); refreshSection() }, r.view === kind ? 100 : Math.max(300, MI.drawn + 5000 - Date.now()))
}
// An item asked about settled (found, nobody knew it, or it failed): its page and the no details list say so now.
// A list view of that kind counts its items without details: redrawn too, every few seconds at most, as for a record found.
function lookupSettled (kind, id) {
  const r = pageRoute()
  const page = r.view === kind && r.id === id
  const list = VIEW_KIND[r.view] === kind
  if (!page && !list) return
  if (kind === 'book') BI.rev++; else MI.rev++
  const at = kind === 'book' ? BI : MI
  clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => { at.drawn = Date.now(); refreshSection() }, page || r.query?.f === 'nf' ? 100 : Math.max(300, at.drawn + 5000 - Date.now()))
}
function wantMedia () {
  if (MI.timer || !MI.info || !mediaOn()) return
  MI.timer = setTimeout(() => {
    MI.timer = null
    // the library's own items only: never a title from another bridge's merged list (sources.js)
    const lists = lookupLists(localCat(), hh => lib.has(hh))
    MI.info.prune(new Set(Object.entries(lists).flatMap(([k, xs]) => xs.map(x => k + ':' + x.id))))
    for (const [k, xs] of Object.entries(lists)) MI.info.want(k, xs)
    const r = pageRoute()
    if (lists[r.view]) MI.info.first(r.view, r.id)
  }, 3000)
}
// The detail page's part: what the files did not say, the summary, and where it came from.
// The credit goes into the line of where its lookup stands, when the page has one (lookupLines).
function mediaAbout (kind, item) {
  MI.info?.first(kind, item.id)
  const a = aboutItem(kind, item)
  const lines = lookupLines(kind, item, a?.credit || '')
  if (!a) return lines
  return [a.line && h('p', { class: 'small' }, a.line), a.summary && h('p', { class: 'summary looked' }, a.summary),
    ...(lines.length ? lines : [a.credit && h('p', { class: 'small credit' }, a.credit)])].map(x => x || null)
}
// Does the page show the item's own words (a source's genres and summary) itself? Not when what was looked up goes first.
const ownWords = item => aboutItem('movie', item)?.own !== false

/* ---- no details: asking again, and which side an item's details come from (infosource.js) ---- */

const VIEW_KIND = { movies: 'movie', shows: 'show', music: 'album', audiobooks: 'book' }
const lookupOf = kind => kind === 'book' ? (infoOn() ? BI.info : null) : (mediaOn() ? MI.info : null)
const stateOf = (kind, item) => kind === 'book' ? BI.info.state(item, { unknownAuthor: UNKNOWN_AUTHOR }) : MI.info.state(kind, item)
// The library's own items (another bridge's are never asked about) of a list view that lack what a lookup could
// give them; none while lookups are off or a linked library is the scope.
function noDetails (viewName) {
  const kind = VIEW_KIND[viewName]
  const svc = lookupOf(kind)
  if (!svc || remoteFilter()) return []
  if (kind === 'book') return svc.missing(localCat().books.filter(b => bookRefs(b).some(r => lib.has(r.h))), { unknownAuthor: UNKNOWN_AUTHOR })
  return svc.missing(kind, lookupLists(localCat(), hh => lib.has(hh))[kind])
}
const missingNote = (viewName, nf) => nf.length > 0 && h('p', { class: 'quietline' }, missingLine(viewName, nf.length) + ' ',
  h('a', { class: 'link', href: href.list(viewName, { f: 'nf' }) }, 'have a look'))
function noDetailsList (viewName, list) {
  const kind = VIEW_KIND[viewName]
  const svc = lookupOf(kind)
  const waiting = kind === 'book' ? svc?.forced() || 0 : svc?.forced(kind) || 0
  return [
    h('div', { class: 'sec-h' }, h('h2', { tabindex: '-1', id: 'nf-h', data: { k: 'nf-h' } }, 'no details'), list.length > 0 && h('span', { class: 'n' }, list.length),
      list.length > 0 && h('button', { class: 'btn sec sm', type: 'button', data: { k: 'look-all' }, disabled: waiting > 0 || null, onclick: () => lookAgain(kind, list, true) }, lookAllLabel(waiting))),
    list.length ? h('div', { class: 'rows' }, list.map((x, n) => noDetailsRow(kind, x, list[n + 1] || list[n - 1]))) : empty('Nothing lacks its details.')]
}
// One item without its details: what happened, ask again, or edit its name (the question). As in needs a look,
// focus moves on to the next row's button once this one has none.
function noDetailsRow (kind, item, next) {
  const k = x => kind + ':' + x.id
  const state = stateOf(kind, item)
  const after = () => {
    refreshSection(true)
    const to = next && view.querySelector(`[data-k="${CSS.escape('nf-again:' + k(next))}"]`)
    ;(to || $('#nf-h'))?.focus({ preventScroll: true })
  }
  const audio = kind === 'album' || (kind === 'book' && item.forms.listen)
  const link = kind === 'movie' ? href.movie(item.id) : kind === 'show' ? href.show(item.id) : kind === 'album' ? href.album(item.artistId, item.id) : href.book(item.id)
  const sub = kind === 'movie' ? [item.year] : kind === 'show' ? [showLine(item)] : kind === 'album' ? [item.artist, item.year] : [item.author === UNKNOWN_AUTHOR ? '' : item.author]
  return h('div', { class: 'row' },
    kind === 'book' && !audio ? h('div', { class: 'ficon ext', 'aria-hidden': 'true' }, item.texts[0].ext) : h('div', { class: 'ficon ' + (audio ? 'audio' : 'video') }, icon(audio ? 'audio' : 'video')),
    h('div', { class: 'rmain' },
      h('a', { class: 'rt', href: link }, item.title),
      h('div', { class: 'rs' }, ...sub.filter(Boolean).map(w => h('span', {}, String(w))), h('span', {}, infoWords(kind, state)))),
    h('div', { class: 'ract' },
      state !== 'queued' && h('button', { class: 'btn sec sm', type: 'button', data: { k: 'nf-again:' + k(item) }, 'aria-label': 'look up ' + item.title + ' again', onclick: () => { lookAgain(kind, [item], true); after() } }, 'look up again'),
      state !== 'queued' && h('button', { class: 'btn sec sm', type: 'button', data: { k: 'nf-pick:' + k(item) }, 'aria-label': 'pick a match for ' + item.title, onclick: () => openPicker(kind, item, after) }, 'pick'),
      h('button', { class: 'btn sec sm', type: 'button', data: { k: 'nf-edit:' + k(item) }, 'aria-label': 'edit ' + item.title, onclick: () => editItem(kind, item, after) }, 'edit')))
}
// Ask again now (the queue's own rules: lookups off or offline leave it waiting; the online handler goes on).
function lookAgain (kind, items, say = false) {
  const svc = lookupOf(kind)
  if (!svc) return
  const r = kind === 'book' ? svc.again(items, { unknownAuthor: UNKNOWN_AUTHOR }) : svc.again(kind, items)
  if (say) toast(againToast(r))
  refreshSection(true)
}
// The name (and so the question) of an item, as its page's edit does.
function editItem (kind, item, then = null) {
  if (kind === 'movie') { const v = item.versions[0]; identify(v.parts[0], v.parts, then); return }
  if (kind === 'show') { identifyGroup(item, then); return }
  if (kind === 'album') { identifyAudio(item.refs, albumFields(item), null, then ? { stay: true, then } : {}); return }
  // what is set is said for both forms: each file takes what is meant for it (library.js textEdit)
  identifyAudio(bookRefs(item), { ...item, type: item.forms.listen ? 'chapter' : 'ebook', author: item.author === UNKNOWN_AUTHOR ? '' : item.author }, item, then ? { stay: true, then } : {})
}
// Which side goes first, for every file of the item that is here (library.js setSource); a choice, never an identify.
function chooseSource (kind, item, to) {
  lib.setSource(item.refs.filter(r => acts(r.h)), to)
  // an album or a book found while it had a cover of its own has no looked-up picture yet: asked for it now
  // (asked by want() alone, its picture only). Nothing looked up yet (it brings its own, so it was never asked): asked now.
  const now = find(localCat(), kind, item.id)
  if (to === 'looked' && now && !now.info) lookAgain(kind, [now])
  if (kind === 'book') wantInfo(); else wantMedia()
}
/**
 * An item's page: where its lookup stands and the one thing to do about it, and the choice of source. Only for an
 * item with a file here, never while a linked library is the scope, nothing while lookups are off.
 */
function lookupLines (kind, shown, credit) {
  const svc = lookupOf(kind)
  const item = svc && find(localCat(), kind, shown.id)
  // the line and its picker: lookups on, a file here, this device's library in scope (offline the sheet still opens)
  const gate = pickerGate({ on: !!svc, online: navigator.onLine, here: !!item?.refs.some(r => lib.has(r.h)), scope: !!remoteFilter() })
  if (gate === 'off' || gate === 'linked') return []
  const m = lookupModel(kind, item, stateOf(kind, item), { on: true, credit })
  if (!m) return []
  const btn = (k, label, onclick) => h('button', { class: 'link', type: 'button', data: { k }, onclick }, label)
  // the page is drawn again after a pick: focus goes to the line's own button there
  const back = k => () => {
    const el = view.querySelector(`[data-k="${k}"]`)
    if (el) el.focus({ preventScroll: true }); else followFocus = { k: 'k:' + k, until: Date.now() + 20000 }
  }
  const buttons = [
    m.action === 'again' && btn('look-again', m.label, () => lookAgain(kind, [item])),
    m.action === 'edit' && btn('look-edit', 'edit', () => editItem(kind, item)),
    m.pick && btn('pick-match', m.pick.label, () => openPicker(kind, item, back('pick-match'))),
    m.pick?.picked && btn('pick-reset', PICK_TEXT.reset, () => { choosePick(kind, item, null); back('pick-match')() })
  ].filter(Boolean)
  return [
    m.text && h('p', { class: 'small credit lookup' }, m.text,
      buttons.length > 0 && (m.text.endsWith('.') || m.text.endsWith('…') ? ' ' : ' · '),
      buttons.map((b, n) => n ? [' · ', b] : b)),
    m.toggle && h('p', { class: 'small lookup' }, m.toggle.text + ' ', btn('use-source', m.toggle.label, () => chooseSource(kind, item, m.toggle.to)))
  ].filter(Boolean)
}
// Which work an item is: the one the user picks from a site's answers (matchpick.js), stored for every file of it here
// (library.js setPick) and asked for by its id from then on; null goes back to automatic. Asked about again at once.
function choosePick (kind, item, pick) {
  lib.setPick(item.refs.filter(r => acts(r.h)), pick)
  const now = find(localCat(), kind, item.id)
  if (now) lookAgain(kind, [now])
  toast(pick ? pickToast({ use: now?.use }) : PICK_TEXT.automatic)
}
/**
 * The sheet: the item's name already searched for at its site, the answers as rows (picture, title, a line), the one
 * shown now marked; one press picks and closes. then(): after a pick or back to automatic, once the page is drawn again.
 */
function openPicker (kind, item, then = null) {
  const svc = lookupOf(kind)
  if (!svc) return
  const rec = kind === 'book' ? item.info && { ...item.info, id: recordPick(item.info) } : item.info
  const st = { form: pickerQuery(kind, item), phase: 'idle', list: [], error: null, site: undefined, until: 0, seq: 0 }
  const shape = kind === 'movie' || kind === 'show' ? 'poster' : 'sq'
  let timer = null
  const status = h('p', { class: 'pstat', role: 'status', 'aria-live': 'polite', data: { k: 'pick-status' } })
  const rows = h('div', { class: 'cands', role: 'list' })
  const note = h('p', { class: 'pnote' })
  const reset = h('button', { class: 'btn sec sm', type: 'button', data: { k: 'pick-back' }, onclick: () => done(null) }, PICK_TEXT.reset)
  const go = h('button', { class: 'btn sm', type: 'submit', data: { k: 'pick-search' } }, PICK_TEXT.search)
  const first = pickerModel({ kind, item, form: st.form })
  const inputs = first.fields.map(f => h('label', { class: 'pf' }, h('span', {}, f.label),
    h('input', { name: f.key, value: f.value, autocomplete: 'off', spellcheck: 'false', inputmode: f.numeric ? 'numeric' : null, maxlength: f.numeric ? 4 : 150, data: { k: 'pick-' + f.key } })))
  const form = h('form', {
    class: 'pickq' + (first.fields.some(f => f.numeric) ? '' : ' two'),
    oninput: () => { st.form = Object.fromEntries(new FormData(form)); draw() }, // the year sorts the answers here, nothing is asked
    onsubmit: ev => { ev.preventDefault(); search() }
  }, inputs, go)
  const close = modal(h('h3', {}, first.heading), first.said && h('p', { class: 'said' }, first.said), form, status, rows, note,
    h('div', { class: 'foot' }, reset, h('button', { class: 'btn sec sm', type: 'button', data: { k: 'pick-close' }, onclick: () => close() }, PICK_TEXT.close)))
  const dlg = form.closest('.dlg')
  dlg.classList.add('picker')
  // the network coming back (or going) changes what the sheet can do: back, the search it could not make is made.
  // Gone with the sheet, however it closes
  const net = () => {
    draw()
    if (navigator.onLine && st.phase === 'idle') search()
  }
  addEventListener('online', net); addEventListener('offline', net)
  dlg.addEventListener('closed', () => { removeEventListener('online', net); removeEventListener('offline', net); clearTimeout(timer) }, { once: true })

  function draw () {
    if (!dlg.isConnected) return
    // a row or a status button drawn again keeps the focus it had (the network's events redraw the sheet)
    const had = dlg.contains(document.activeElement) ? document.activeElement : null
    const gate = pickerGate({ on: !!lookupOf(kind), online: navigator.onLine, here: true, scope: false })
    const m = pickerModel({ kind, item, form: st.form, phase: st.phase, list: st.list, error: st.error, site: st.site, until: st.until, now: Date.now(), offline: gate === 'offline', on: gate !== 'off', rec, pick: item.pick })
    go.disabled = m.search.disabled || !cleanQuery(kind, st.form)
    const act = m.status.action && h('button', { class: 'link', type: 'button', data: { k: 'pick-' + m.status.action }, onclick: () => search(m.status.action === 'retry' ? { retry: true, site: st.site } : { site: 'cinemeta' }) },
      m.status.action === 'retry' ? PICK_TEXT.retry : PICK_TEXT.cinemeta)
    status.replaceChildren(m.status.text, act ? ' ' : '', act || '')
    rows.replaceChildren(...m.rows.map(r => {
      const art = candPicture(r.art) === r.art ? r.art : null
      const made = madeCover(r.title, { seed: r.pick })
      return h('div', { role: 'listitem' }, h('button', { class: 'cand', type: 'button', 'aria-current': r.current ? 'true' : null, data: { k: 'cand:' + r.pick }, onclick: () => done(r.pick) },
        h('span', { class: 'cph ' + shape, style: { background: (art ? `url("${art}") center / cover no-repeat, ` : '') + made.bg }, 'aria-hidden': 'true' }, !art && h('span', { class: 'pm' }, made.mark)),
        h('span', { class: 'ct' }, h('span', { class: 'cn' }, r.title), r.sub && h('span', { class: 'csub' }, r.sub)),
        r.current && h('span', { class: 'cur' }, PICK_TEXT.current)))
    }))
    rows.hidden = !m.rows.length
    note.textContent = m.note
    reset.hidden = !m.reset
    if (had && !had.isConnected) ((had.dataset.k && dlg.querySelector(`[data-k="${CSS.escape(had.dataset.k)}"]`)) || inputs[0]?.querySelector('input'))?.focus({ preventScroll: true })
  }
  async function search (opts = {}) {
    const q = cleanQuery(kind, st.form)
    if (!q || !navigator.onLine || st.phase === 'asking') return
    const seq = ++st.seq
    st.phase = 'asking'; st.error = null
    st.site = opts.site || (kind === 'album' ? 'apple' : kind === 'book' ? 'openlibrary' : kind === 'show' ? 'tvmaze' : 'cinemeta')
    draw()
    const r = kind === 'book' ? await svc.candidates(q, { retry: !!opts.retry }) : await svc.candidates(kind, q, opts)
    clearTimeout(timer)
    if (seq !== st.seq || !dlg.isConnected) return // a later search, or the sheet is gone
    Object.assign(st, { list: r.list || [], site: r.site || st.site, error: r.error || null, until: r.until || 0, phase: r.error ? 'error' : 'done' })
    draw()
    // a busy site: the search and "try again" come back when it may be asked again
    if (r.until) timer = setTimeout(draw, Math.max(0, r.until - Date.now()) + 50)
  }
  function done (pick) {
    close()
    choosePick(kind, item, pick)
    then?.()
  }
  draw()
  // the item's own name, asked at once; a nameless one waits for a name
  if (cleanQuery(kind, st.form) && navigator.onLine) search()
}
function mediaFooter () {
  return h('footer', { class: 'fine' }, (mediaOn() ? MEDIA_TEXT.on : MEDIA_TEXT.off) + ' ',
    h('button', { class: 'link', type: 'button', data: { k: 'mediainfo' }, onclick: () => { lib.setPref('mediainfo', mediaOn() ? 0 : null); if (!mediaOn()) MI.info?.stop(); MI.rev++; MI.wholePics = new Set(); wantMedia(); refreshSection(true) } }, mediaOn() ? 'turn off' : 'turn on'))
}

// Books keep a speed of their own, remembered in this browser; music goes back to its own after one.
let musicRate = 1
const playingBook = () => S.play && lib.get(S.play.hash)?.files?.[S.play.idx]?.m?.type === 'chapter'
const bookRate = () => { const r = lib.pref('bookRate'); return r >= 0.25 && r <= 4 ? r : 1 }
function setBookRate (r) {
  lib.setPref('bookRate', r)
  if (playingBook()) setRate(r)
  refreshSection()
}
function setRate (r) {
  if (!playingBook()) musicRate = r
  decks.rate = r
  // a speed that is not a preset (a plugin may set 1.1) gets its own option, so the dock shows it
  if (dk?.rate) { dk.rate.replaceChildren(...rateChoices(r, dk.book ? BOOK_RATES : undefined).map(x => h('option', { value: String(x) }, x + '×'))); dk.rate.value = String(r) }
}

async function startPlugins (backend) {
  PL.store = createPluginStore(backend)
  PL.host = createPluginHost({
    // opened straight into the plugins section: start nothing until the user acts (a plugin that
    // breaks the page must never keep the user from removing it)
    held: pageRoute().view === 'plugins',
    store: PL.store,
    sandbox: (source, hooks) => createSandbox(source, hooks, { document, window, MessageChannel, crypto, parent: document.body }),
    workerSource,
    makeApi: p => buildApi(p, { ...pluginDeps(), settings: id => PL.host.settings(id), subscribe: (id, name) => PL.host.subscribe(id, name) }),
    // source definitions: read by Mote's own interpreter, no sandbox (plugin-sources.js)
    declarative: p => createDeclarative(p, { page: pageActions, notes: PL.store.host(p.id, p.data), lock: navigator.locks ? (name, fn) => navigator.locks.request(`mote:plugin ${p.id} ${name}`, () => fn()) : null }),
    onStop: id => { NETS.stop(id); PROXIES.stop(id) },
    onChange: pluginsChanged
  })
  await PL.host.load()
  PL.repos = ((await PL.store.meta.get('repos')) || []).map(address => ({ address, repo: parseRepo(address), list: null, error: null })).filter(r => r.repo)
  PL.sync = (await PL.store.meta.get('sync')) || { agreed: {}, removed: {} }
  pluginsChanged()
}

let pluginsTimer = null
function pluginsChanged () {
  if (!PL.host) return
  const next = contributions(PL.host.list())
  if (JSON.stringify(next) !== JSON.stringify(PL.contrib)) { PL.contrib = next; PL.rev++; if (tv) drawPlayerActions(tv) }
  tv?.tracks.prune(subtitlePlugins(PL.host.list()))
  takeScenes(); lookNets()
  if (PL.panel && !next.actions.some(a => a.pid === PL.panel.pid && a.id === PL.panel.id)) closePanel()
  clearTimeout(pluginsTimer)
  pluginsTimer = setTimeout(() => {
    const r = pageRoute()
    if (r.view === 'plugins') { if ($('#modal').hidden) showPlugins({ quiet: true }) } else if (SECTION_VIEWS.has(r.view)) refreshSection(true)
    else if (r.view === 'apps' && $('#modal').hidden) showApps()
    else renderTabs(r)
    classifySoon()
  }, 50)
}

// The catalog leaves out files a plugin's media type claimed (plugin-registry.js).
function claimSkip () {
  if (!PL.contrib.media.length) return undefined
  const memo = new Map()
  return (e, f) => {
    if (!e.pa) return false
    if (!memo.has(e.h)) memo.set(e.h, leaves(claimOf(e, PL.contrib.media)))
    return memo.get(e.h)(f)
  }
}

/* ---- classification: a media type's classifier sees new and changed library items ---- */
let classifyTimer = null
let classifying = false
function classifySoon (ms = 1500) { clearTimeout(classifyTimer); classifyTimer = setTimeout(classifyAll, ms) }
async function classifyAll () {
  if (classifying || !PL.host || PL.host.held()) return
  classifying = true
  try {
    // entries indexed before an extension was known (.m4b) are read again once, so a media type sees them
    if (PL.contrib.media.length) await lib.reindexOthers()
    for (const m of PL.contrib.media) {
      const p = PL.host.get(m.pid)
      if (!p || ['crashed', 'invalid', 'changed'].includes(p.state)) continue
      const notes = PL.store.host(m.pid, p.rec.data)
      const memoKey = 'classify:' + m.id
      for (let round = 0; round < 40; round++) {
        const memo = await notes.get(memoKey)
        const n = await classifyPass(lib.all(), m, {
          version: p.rec.version,
          memo,
          call: list => PL.host.call(m.pid, 'classify', [{ media: m.id, items: list }]),
          annotate: (hh, v) => lib.setAnnotation(hh, m.pid, v),
          saveMemo: next => notes.set(memoKey, next)
        }).catch(err => { console.warn('plugin classify', m.pid, err); return -1 })
        const after = await notes.get(memoKey)
        if (n < 0 || !memoMoved(memo, after) || !toClassify(lib.all(), m, after, p.rec.version, 1).length) break
      }
    }
  } finally { classifying = false }
}

/* ---- events: what a subscribed plugin hears ---- */
let libEventTimer = null
lib.onChange(() => {
  clearTimeout(libEventTimer)
  libEventTimer = setTimeout(() => { PL.host?.emit('library', { revision: lib.revision() }); classifySoon() }, 1000)
})
addEventListener('hashchange', () => { if (RM.at.stays(location.hash) || RD.at.stays(RM.at.under(location.hash))) return; const r = pageRoute(); if (r.view !== 'plugins') PL.host?.release(); if (r.view !== 'plugin') PL.pictures.clear(); if (!FL.find.open && r.view !== 'plugin') PL.host?.stopRuns(); PL.host?.emit('route', r.view === 'plugin' ? { view: 'plugin', pid: r.pid, tab: r.tab } : { view: r.view }) })
const playerEvent = () => PL.host?.emit('player', pluginDeps().player.state())
hear('play', playerEvent)
hear('pause', () => { if (!heldPause()) playerEvent() }) // the converter waiting for sound is no pause
hear('ended', playerEvent)

/* ---- apps: every plugin tab, by plugin (nav.js appsModel); with exactly one, that tab itself ---- */
function showApps () {
  const r = pageRoute()
  if (r.view !== 'apps') return
  const one = appsLanding(PL.contrib.tabs)
  if (one && !RM.at.open() && !RD.at.open()) {
    // replaceState fires no hashchange: plugins hear of the tab here, as they would from a link
    putPage(one)
    const t = parseRoute(one)
    PL.host?.emit('route', { view: 'plugin', pid: t.pid, tab: t.tab })
    return route()
  }
  leaveForPage(r)
  document.title = 'apps · Mote'
  const groups = appsModel(PL.contrib.tabs)
  view.replaceChildren(h('h1', { class: 'display' }, NAV_TEXT.apps),
    groups.length
      ? h('ul', { class: 'apps' }, groups.map(g => h('li', { class: 'app' },
        h('h2', { class: 'appname' }, icon('plug'), ' ', g.name),
        h('ul', { class: 'apptabs' }, g.tabs.map(t => h('li', {}, h('a', { href: t.href, data: { k: 'app:' + g.pid + ':' + t.id } }, t.label)))))))
      : h('p', { class: 'quietline' }, NAV_TEXT.noApps, ' ', h('a', { class: 'link', href: href.plugins() }, 'plugins')))
}

/* ---- a plugin's tab ---- */
async function showPluginTab (r, { warmed = false } = {}) {
  S.cur = null; V.hash = null; S.from = S.fromKey = null
  closeTheater(false); gc()
  renderTabs(r); renderSubnav(null)
  if (document.activeElement !== qInput) qInput.value = ''
  const tab = PL.contrib.tabs.find(t => t.pid === r.pid && t.id === r.tab)
  const p = PL.host?.get(r.pid)
  if (!tab || !p) {
    view.replaceChildren(h('h1', { class: 'display' }, 'not available'), empty('This plugin is not installed or is turned off.'), h('p', {}, h('a', { class: 'link', href: href.plugins() }, 'plugins')))
    document.title = 'plugins · Mote'
    return
  }
  const attribution = () => h('p', { class: 'pfrom' }, icon('plug'), attributionOf(tab.label, p.rec.name))
  const from = pageHash()
  // a newer render of the same route (a refresh after an event) wins over a slower, older one
  const gen = (showPluginTab.gen = (showPluginTab.gen || 0) + 1)
  const stale = () => pageHash() !== from || gen !== showPluginTab.gen
  if (!view.querySelector('.pfrom')) view.replaceChildren(attribution(), h('p', { class: 'quietline', role: 'status' }, 'loading…'))
  document.title = tab.label + ' · Mote'
  let tree
  try {
    const raw = await PL.host.call(r.pid, 'view', [{ tab: r.tab, path: r.path, query: r.query }])
    tree = checkView(raw, { hosts: p.rec.granted.hosts, assets: new Set(p.rec.manifest.files), thumbs: p.rec.granted.permissions.includes('library.read'), perms: new Set(p.rec.granted.permissions), own: !!p.rec.manifest.contributes.tabs.find(t => t.id === r.tab)?.shelves, nets: mayFetchNets(p.rec.manifest) })
    await noteView(PLUGIN_RETURNED, r.pid, tree, linkRules(p.rec.granted))
  } catch (err) {
    if (stale()) return
    view.replaceChildren(attribution(), h('h1', { class: 'display' }, tab.label), h('p', { class: 'notice' }, `${p.rec.name} could not show this: ${err.message}`), h('p', {}, h('a', { class: 'link', href: href.plugins() }, 'plugins')))
    return
  }
  if (stale()) return
  const pkg = PL.host.get(r.pid)?.pkg
  const cold = new Set()
  const node = renderView(tree, {
    h,
    icon,
    label: p.rec.name,
    idPrefix: 'pv-' + r.pid.replace(/\W/g, '-'),
    href: a => a.route != null ? href.plugin(r.pid, r.tab, a.route, a.q) : null,
    go: link => { location.hash = link },
    poster: id => mediaOn() ? posterUrl(`https://images.metahub.space/poster/medium/${id}/img`) : null,
    image: src => src.startsWith('asset:') ? assetUrl(pkg, src.slice(6)) : src.startsWith('thumb:') ? thumbUrl(src.slice(6), cold) : src,
    emit: (a, values) => pluginAction(r, a, values)
  })
  const fk = focusKeyOf(document.activeElement)
  node.dataset.pv = ''
  const put = () => view.replaceChildren(attribution(), node)
  // the same screen again keeps what the user is typing; another screen of the tab starts afresh
  const kept = showPluginTab.shown === from ? redraw(view, put) : put()
  showPluginTab.shown = from
  fillPluginImages(node, r.pid, PL.pictures, r.pid + '/' + r.tab)
  markNowPlaying()
  if (fk && !kept) byFocusKey(fk)?.focus({ preventScroll: true })
  // pictures not read from IndexedDB yet: read them, then draw this screen again if it is still the one shown
  // (once: a picture that cannot be read stays missing rather than redrawing again and again)
  if (cold.size && !warmed) {
    await Promise.all([...cold].map(k => lib.thumb(k).catch(() => null)))
    if (!stale()) showPluginTab(r, { warmed: true })
  }
}
function thumbUrl (k, cold) {
  const { url, cold: key } = thumbPicture(k, lib.cachedThumb)
  if (key) cold?.add(key)
  return url
}
async function pluginAction (r, a, values) {
  try {
    // the user pressed this, in the plugin's own tab: the page carries it out itself
    if (a.open != null) {
      const hand = pluginDeps().netHand(a.open, r.pid)
      if (hand) return hand()
      if (await openFromPlugin(a.open, r.pid) === false) toast('That is not a magnet link or share link.', 'bad')
      return
    }
    if (a.play) {
      if (!lib.get(a.play.h)?.files?.[a.play.i]) return
      // the plugin wrote what stands on its button: that press agrees to nothing Mote's sheet would ask
      if (pluginDeps().asksFirst(a.play.h, a.play.i, 'play')) return toast(NET_TEXT.press)
      return void pluginDeps().player.play({ ...a.play, at: a.at ?? null })
    }
    if (a.net) return openNet(r.pid, a.net)
    PL.activation.grant(r.pid) // the press goes to the plugin: it may start one visible thing
    await PL.host.call(r.pid, 'event', [{ tab: r.tab, path: r.path, event: a.event, value: a.value ?? null, values: values ?? null }])
    const now = pageRoute()
    if (now.view === 'plugin' && now.pid === r.pid) showPluginTab(now)
  } catch (err) { toast(`${pluginName(r.pid)}: ${err.message}`, 'bad') }
}

/* ---- search providers: what each answered for the words of the search (askPlugins, findWorks) ---- */
// a search's results leave memory with their pictures
function dropResult (k) { PL.results.get(k)?.blobs?.clear(); PL.results.delete(k) }
/** With the search closed, answers stay until they are 10 minutes old: the same words ask nobody again. */
function sweepFind () {
  clearTimeout(FL.old); FL.old = 0
  if (FL.find.open) return // closing it comes back here
  const { old, wait } = nextSweep(PL.results, Date.now())
  old.forEach(dropResult)
  if (wait != null) FL.old = setTimeout(sweepFind, wait)
}
function clearResults () { for (const k of [...PL.results.keys()]) dropResult(k) }
// round: of a plugin whose answers come bit by bit (`again`): the first page is asked for once more, and its rows replace the ones there
// agreed: the user pressed Mote's own button for words that came with the address
async function loadProviderPage (s, text, rec, page, round = 0, agreed = false) {
  clearTimeout(rec.timer); rec.timer = null
  rec.loading = true
  if (agreed) rec.pages = [] // what it found without leave to search
  if (!round) findSoon()
  try {
    const granted = PL.host.get(s.pid)?.rec.granted
    const nets = !!granted?.permissions.includes('networks')
    const run = () => PL.host.call(s.pid, 'search', [{ provider: s.id, query: text, page, ...(nets && { round }) }])
    if (page === 1 && !round) rec.untyped = nets && !agreed && !TYPED.is(FL.find.text)
    const raw = rec.untyped ? await run() : await NETS.typed(s.pid, text, { page, round }, run)
    const res = searchResults(raw, granted?.hosts || [], PROVIDER_ROWS, linkRules(granted), nets ? v => NETS.rowOk(s.pid, v) : null)
    noteResults(PLUGIN_RETURNED, s.pid, res.items)
    if (page === 1) providerRound(rec, res, round); else { providerPageDone(rec, res, page); rec.again = 0 }
    rec.got = true; rec.seq ||= ++FL.seq
  } catch (err) {
    rec.again = 0
    const k = `${s.pid}|${s.id}|${text}`
    if (providerPageFailed(rec, err, page) === 'forget' && PL.results.get(k) === rec) { dropResult(k); return }
  }
  rec.loading = false
  findSoon()
  goOn(s, text, rec)
}
// The next round, while the search is on screen. Coming back to it goes on (askPlugins); a tab out of sight waits.
function goOn (s, text, rec) {
  if (!rec.again || rec.timer || rec.loading) return
  rec.timer = setTimeout(() => {
    rec.timer = null
    if (wordsNow() !== text || PL.results.get(`${s.pid}|${s.id}|${text}`) !== rec) return
    if (document.hidden) return goOn(s, text, rec)
    loadProviderPage(s, text, rec, 1, rec.round + 1)
  }, rec.again)
}
/* ---- item actions on a torrent's page ---- */
function pluginActions (hash) {
  return PL.contrib.actions.filter(a => a.on === 'torrent').map(a =>
    h('button', {
      class: 'btn sec',
      type: 'button',
      title: `${a.label} (${a.name}, a plugin)`,
      onclick: async () => {
        try {
          PL.activation.grant(a.pid)
          const v = await PL.host.call(a.pid, 'action', [{ action: a.id, h: hash }])
          if (typeof v === 'string' && v.trim()) toast(`${a.name}: ${v.trim().slice(0, 200)}`)
        } catch (err) { toast(`${a.name}: ${err.message}`, 'bad') }
      }
    }, [icon('plug'), a.label]))
}

/* ---- a plugin's panel: over the video (actions with on: "player"), or on a film's or a show's page (on: "item") ---- */
// parts: the file the page's play button starts, then the others; the panel is told of the first this library holds.
function pluginItemActions (refs, parts) {
  const ref = parts.find(r => acts(r.h))
  if (!ref) return []
  return itemActions(PL.contrib, remoteOnly(refs)).map(a => h('button', {
    class: 'btn sec',
    type: 'button',
    title: `${a.label} (${a.name}, a plugin)`,
    data: { k: `plugin:${a.pid}:${a.id}` },
    onclick: () => openPanel(a, ref.h, ref.i)
  }, [icon('plug'), a.label]))
}
// Drawn again when plugins change: a link straight to a video opens the theater before they are read.
function drawPlayerActions (mine) {
  mine.pluginBtns.replaceChildren(...playerActions(PL.contrib, mine.kind).map(a => h('button', {
    class: 'btn sec sm',
    type: 'button',
    title: `${a.label} (${a.name}, a plugin)`,
    onclick: () => openPanel(a, mine.hash, mine.idx)
  }, icon('plug'), a.label)))
  mine.pluginBtns.hidden = !mine.pluginBtns.childElementCount
}

// Its view tree in a dialog: the theater stays open under it (a plugin's tab would close it), and keys
// typed in it never reach the player (keys.js, modal). One at a time; it goes when the file changes.
let panelsOpened = 0
function openPanel (a, hash, idx) {
  closePanel()
  const root = h('div', {}, h('p', { class: 'quietline', role: 'status' }, 'loading…'))
  const bucket = pictureStore(u => URL.revokeObjectURL(u))
  const p = { pid: a.pid, id: a.id, name: a.name, at: a.on, h: hash, i: idx, root, bucket, gen: 0, opened: ++panelsOpened }
  p.close = modal(h('h3', {}, a.label), h('p', { class: 'pfrom' }, icon('plug'), ` from ${a.name}, a plugin`), root,
    h('div', { class: 'foot' }, h('span'), h('button', { class: 'btn sec sm', type: 'button', onclick: () => closePanel() }, 'close')))
  PL.panel = p
  drawPanel(p)
}
// Escape, a press beside it or another dialog in its place also take it off the page.
const panelShown = p => PL.panel === p && p.root.isConnected
function closePanel () {
  const p = PL.panel
  PL.panel = null
  if (!p) return
  p.bucket.clear()
  if (p.root.isConnected) p.close() // else the dialog on show is another one
}
// the file, and this plugin's own subtitles on it (its state may outlive them)
const argsOf = p => panelArgs(p, lib.get(p.h), tv?.tracks.get(p.pid))
async function drawPanel (p) {
  if (!panelShown(p)) { if (PL.panel === p) closePanel(); return }
  const gen = ++p.gen
  const stale = () => !panelShown(p) || gen !== p.gen
  let node
  try {
    const raw = await PL.host.call(p.pid, 'view', [{ ...argsOf(p), path: '', query: {} }])
    if (stale()) return
    const rec = PL.host.get(p.pid).rec
    // opening or playing something else would close the video under the panel: those actions are refused here
    const perms = new Set(rec.granted.permissions.filter(x => x !== 'open' && x !== 'player.control'))
    const tree = checkView(raw, { hosts: rec.granted.hosts, assets: new Set(rec.manifest.files), thumbs: perms.has('library.read'), perms })
    node = renderView(tree, {
      h,
      icon,
      label: p.name,
      idPrefix: 'pp-' + p.pid.replace(/\W/g, '-'),
      href: () => null, // a panel has no address of its own
      image: src => src.startsWith('asset:') ? assetUrl(PL.host.get(p.pid)?.pkg, src.slice(6)) : src.startsWith('thumb:') ? thumbUrl(src.slice(6)) : src,
      emit: (a, values) => panelAction(p, a, values)
    })
  } catch (err) {
    if (stale()) return
    node = h('p', { class: 'notice' }, `${p.name} could not show this: ${err.message}`)
  }
  // results may land while the user is typing: redraw() keeps what they typed, and their place
  if (redraw(p.root, () => p.root.replaceChildren(node)) === false) p.root.closest('.dlg').focus({ preventScroll: true })
  fillPluginImages(node, p.pid, p.bucket)
}
async function panelAction (p, a, values) {
  if (a.event == null || !panelShown(p)) return
  try {
    PL.activation.grant(p.pid) // the press goes to the plugin: it may do one visible thing
    await PL.host.call(p.pid, 'event', [{ ...argsOf(p), event: a.event, value: a.value ?? null, values: values ?? null }])
    if (PL.panel === p) drawPanel(p)
  } catch (err) { toast(`${p.name}: ${err.message}`, 'bad') } // the screen stays, with what was typed in it
}

/* ---- the plugins section ---- */
async function addZip (file) {
  if (file.size > 2 * 1024 * 1024) return refused(file.name, ['the file is larger than 2 MiB'])
  const r = await fromZip(new Uint8Array(await file.arrayBuffer()))
  if (!r.ok) return refused(file.name, r.errors)
  offerPackage(r.pkg, { kind: 'zip', name: file.name.slice(0, 80) })
}
function refused (title, errors) {
  PL.failed = { title, errors }
  if (pageRoute().view !== 'plugins') location.hash = href.plugins()
  else showPlugins({ quiet: true })
  toast(`${title} was not installed: it failed the checks.`, 'bad')
}

/* ---- the owner's search on the networks (netsearch.js decides, netsearch-view.js draws) ---- */
const FIND = createNetSearch({
  bridge: engine.networks,
  facts: netFacts,
  plugins: () => engine.mode === 'bridge' && PL.host ? PL.host.list() : [],
  stopped: () => stoppedWords(gateHere()),
  timers: { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: t => clearTimeout(t) },
  changed: () => drawFinds(),
  take: item => takeNetItem(item),
  play: (hh, i) => { playFile(hh, i) }, // the press was for this
  say: text => toast(text),
  stands: () => FL.find.open && !FL.n && TYPED.is(FL.find.text) ? wordsNow() : null,
  // for a network where Mote makes the name at the first search (netsearch.js)
  own: () => netAt().own,
  waiting: () => { const why = gateHere()?.why; return why === 'starting' || (why === 'choose' && gateHere().editable) ? why : null },
  account: id => NS.states?.find(s => s.id === id)?.account || null,
  told: { count: () => netTold(), add: () => { try { localStorage.setItem(TOLD_KEY, String(netTold() + 1)) } catch { /* no storage: the line shows again */ } } },
  way: () => othersSee(gateHere())
})
const TOLD_KEY = 'mote.netmade' // how often the line about the made name was up
const netTold = () => { try { return Number(localStorage.getItem(TOLD_KEY)) || 0 } catch { return 0 } }
const FINDS = netViews(h, {
  search: () => FIND.search(wordsNow() || ''),
  choose: () => openHow(),
  stop: () => FIND.stop(),
  more: what => FIND.more(what),
  fetch: (copy, mode) => FIND.fetch(copy, mode),
  // the button he pressed becomes "picked": on to the play of what he chose
  use: (n, k) => { FIND.use(n, k); document.querySelector('#netfind [data-k^="npage:play:"]')?.focus() },
  href: n => href.search(wordsNow() || '', n),
  mark: net => markNode(h, svgNode, marks().named(net)), // a find is from a network: marked whatever else is here
  get about () { return docsHref('bridge', 'on-without-a-sign-in') },
  off: id => netDo(id, 'off', () => engine.networks.off(id)),
  person: who => NETCARD.person(who),
  read: who => openPerson(who),
  readIcon: sent => personGlyph(sent),
  back: () => { FL.n = null; drawFind() },
  glyph: () => wayGlyph(),
  hold: ev => gateAct('vpn', ev),
  get settings () { return href.mote() }
})
/* ---- what a person wrote (netperson.js decides, netperson-view.js draws) ---- */
const PERSON = createNetPerson({
  bridge: { messages: (id, at) => engine.networks.messages(id, at), about: (id, at) => engine.networks.about(id, at), hide: (id, at) => engine.networks.hideSource(id, at) },
  when: at => new Date(at * 1000).toLocaleDateString(),
  changed: () => drawPerson(),
  hid: () => { FIND.reread(); WRITERS.reread() }
})
// who wrote, for a network's row in the settings: on the bridge's own computer alone
const WRITERS = createNetWriters({ wrote: id => engine.networks.wrote(id), changed: () => drawNets() })
function netWriters (id) {
  const n = netNow(id)
  if (netAt().own !== true || !n?.facts?.messages) return null
  WRITERS.heard(id, n.now?.wrote)
  const m = WRITERS.of(id)
  return m && netWritersView(h, id, m, {
    toggle: () => WRITERS.toggle(id),
    pick: w => openPerson({ net: id, at: w.at, name: w.name, profile: !!n.facts.profile && netNow(id)?.now?.state === 'ready' })
  })
}
/** A speech bubble, with a dot in it when something was sent to the owner. */
const personGlyph = sent => svgNode('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' }, [
  svgNode('path', { d: 'M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z' }),
  ...(sent ? [svgNode('circle', { cx: '8', cy: '7', r: '2', class: 'fill' })] : [])
])
const personDraw = netPersonView(h, { again: () => PERSON.again(), hide: () => PERSON.hide(), close: () => PERSON_SHEET.shut?.() })
const PERSON_SHEET = { shut: null, root: null }
function openPerson (who) {
  const root = h('div', { class: 'netsheet netperson' })
  PERSON.close()
  PERSON_SHEET.root = null
  PERSON.open(who)
  PERSON_SHEET.root = root
  drawPerson()
  const shut = PERSON_SHEET.shut = modal(root)
  // closed by the owner, or another dialog took its place
  root.closest('.dlg').addEventListener('closed', () => {
    if (PERSON_SHEET.shut !== shut) return
    PERSON_SHEET.shut = PERSON_SHEET.root = null; PERSON.close()
    // what opened it can be gone by now: a person who was hidden
    setTimeout(() => { if (document.activeElement === document.body) (byFocusKey(`k:net:${who.net}:wrote`) || document.getElementById('nets') || view).focus({ preventScroll: true }) }, 0)
  }, { once: true })
}
function drawPerson () {
  const { root } = PERSON_SHEET
  const m = PERSON.model()
  if (!root || !m) return
  const at = root.contains(document.activeElement) ? document.activeElement.dataset.k : null
  const title = root.querySelector('h3')?.id // the dialog is named by it (modal, ui.js)
  root.replaceChildren(...personDraw(m))
  if (title) root.querySelector('h3').id = title
  if (at) (root.querySelector(`[data-k="${CSS.escape(at)}"]`) || root.querySelector('[data-k="npe-close"]'))?.focus()
}
/* ---- the picture of that search (netpicture.js): the band over its results, and the small round one while a song loads ---- */
const CALM_STILL = () => calm() // a still picture, drawn when data changes
// the colours of the stylesheet, or the system's own where those are forced
function netInk () {
  if (FORCED.matches) {
    const sys = name => { const p = h('i', { style: { color: name, forcedColorAdjust: 'none' }, hidden: true }); document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c }
    const text = sys('CanvasText'); const mark = sys('Highlight')
    return { bg: sys('Canvas'), line: text, ctl: text, text, dim: text, faint: text, accent: mark, hi: mark, lo: mark, grey: sys('GrayText'), track: text }
  }
  const css = getComputedStyle(document.documentElement); const v = k => css.getPropertyValue('--' + k).trim()
  return { bg: v('bg'), line: v('line'), ctl: v('ctl'), text: v('text'), dim: v('dim'), faint: v('faint'), accent: v('accent'), hi: v('accent-hi'), lo: v('accent-lo'), grey: v('pic-grey'), track: v('pic-track') }
}
/** What is fetched from whom, with those only just asked for. */
function netFetches (d) {
  const map = fetchesOf(dlSnap(), d.owners)
  for (const k of d.asked) if (!map.has(k)) map.set(k, { status: 'asking', place: null, have: 0, length: 0, down: 0 })
  return map
}
const BAND = { view: null, M: newNet(geometry(2, 2)), ctx: null, ink: null, raf: 0, last: 0, inSight: false, nets: [], out: new Map(), at: null, busy: false, timer: 0 }
function makeBand () {
  const view = netBand(h, { model: () => BAND.M, now: () => performance.now(), paint: () => paintBand(), lights: lightFind, go: showFind })
  const el = view.canvas
  BAND.ctx = el.getContext('2d')
  new ResizeObserver(() => {
    const w = el.clientWidth; const hh = el.clientHeight
    if (!w || !hh) return
    const dpr = Math.min(2, devicePixelRatio || 1)
    el.width = Math.round(w * dpr); el.height = Math.round(hh * dpr)
    BAND.ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    if (BAND.M.geom.w !== w || BAND.M.geom.h !== hh) resizeNet(BAND.M, geometry(w, hh))
    paintBand()
  }).observe(el)
  new IntersectionObserver(([e]) => { BAND.inSight = e.isIntersecting; askUploads(); runBand() }).observe(el)
  return view
}
// whatever goes wrong in here, the results go on without the picture
function paintBand () {
  if (!BAND.view || BAND.M.geom.w < 3) return
  try { BAND.ink ||= netInk(); drawNet(BAND.ctx, BAND.M, performance.now(), BAND.ink, CALM_STILL()) } catch (e) { console.warn('picture off:', e); BAND.view.el.hidden = true }
}
const bandMoves = () => !!BAND.view?.el.isConnected && BAND.inSight && !outOfSight() && !CALM_STILL() && netMoving(BAND.M, performance.now())
function bandFrame (t) {
  BAND.raf = 0
  if (!bandMoves()) return paintBand() // the last one: everything at rest
  BAND.raf = requestAnimationFrame(bandFrame)
  if (t - BAND.last < NET_FRAME_MS - 2) return
  BAND.last = t
  paintBand()
}
function runBand () { if (!BAND.raf && bandMoves()) BAND.raf = requestAnimationFrame(bandFrame) }
/** The band for the words q, brought up to what is known now, or null: nothing of it is there, and nothing is asked. */
function feedBand (q) {
  const d = NETWORKS_OFFERED ? FIND.picture(q) : null
  if (!d) { clearInterval(BAND.timer); BAND.timer = 0; return null }
  BAND.view ||= makeBand()
  BAND.timer ||= setInterval(askUploads, 1000)
  const M = BAND.M; const now = performance.now()
  beginNet(M, d.id, now)
  answerNet(M, d.list, now)
  M.listening = d.listening
  setNet(M, d.state)
  BAND.nets = d.shared
  fetchedNet(M, netFetches(d), now)
  outRead(M, d.state === 'stopped' ? [] : d.shared.flatMap(id => BAND.out.get(id) || []))
  BAND.ink = null
  BAND.view.update(d.count)
  paintBand()
  runBand()
  return BAND.view.el
}
// what goes out, only while the band is in sight and something is shared (netpicture.js uploadsDue)
async function askUploads () {
  const el = BAND.view?.el
  if (!el?.isConnected) { clearInterval(BAND.timer); BAND.timer = 0; return }
  if (!uploadsDue({ inSight: BAND.inSight, hidden: outOfSight(), stopped: BAND.M.state === 'stopped', shared: BAND.nets.length > 0, busy: BAND.busy, at: BAND.at }, Date.now())) return
  BAND.busy = true; BAND.at = Date.now()
  for (const id of BAND.nets) BAND.out.set(id, checkUploads(await engine.networks.uploads(id).catch(() => null), id))
  BAND.busy = false
  refeed()
}
const refeed = () => { const el = document.getElementById('netfind'); if (el && !el.dataset.n && BAND.view?.el.isConnected) feedBand(el.dataset.q) }
addEventListener('visibilitychange', () => { paintBand(); askUploads(); runBand() })
// a row and its dots light each other
const findRow = a => Number(a.dataset.k.slice(1))
function lightFind (n) { for (const row of document.querySelectorAll('#netfind .nrow')) row.classList.toggle('lit', !!row.querySelector(`[data-k="n${n}"]`)) }
function showFind (n) {
  const link = () => document.querySelector(`#netfind [data-k="n${n}"]`)
  if (!link()) FIND.reveal(n)
  const a = link()
  if (!a) return
  a.focus({ preventScroll: true })
  a.scrollIntoView({ block: 'center', behavior: calm() ? 'auto' : 'smooth' })
}
function listenRows (el) {
  const on = ev => { const a = ev.target.closest?.('.nrow')?.querySelector('a.rt'); if (a) BAND.view?.find(findRow(a)); else if (!ev.target.closest?.('.npic')) BAND.view?.find(null) }
  el.addEventListener('pointerover', on)
  el.addEventListener('focusin', on)
  for (const ev of ['pointerleave', 'focusout']) el.addEventListener(ev, e => { if (!el.contains(e.relatedTarget)) BAND.view?.find(null) })
}

/** The section under a search, or the page of one find (n). It is there also while it shows nothing, to be filled when the bridge has answered. */
function netFindSection (text, n = null) {
  const el = h('section', { class: 'shelf netfind', id: 'netfind', 'aria-label': FIND_TEXT.head, data: n ? { q: text, n } : { q: text } })
  listenRows(el)
  fillFinds(el)
  return el
}
function fillFinds (el) {
  const { q, n } = el.dataset
  // a redraw of the page before (Enter sooner than the field moved it) must not end the newer search
  if (q === wordsNow()) FIND.at(q)
  const m = FIND.model(q)
  el.hidden = !m
  const rows = !!m && (!!n || m.albums.length + m.songs.length > 0)
  const changed = rows !== MARKS.rows
  Object.assign(MARKS, { rows, draw: changed ? null : MARKS.draw })
  const band = m && !n ? feedBand(q) : null
  const children = !m ? [] : n ? FINDS.page(FIND.page(Number(n), q)) : FINDS.section(m, band)
  // the band stays where it is, with the focus it may have and what a screen reader heard
  if (band) fillAround(el, children, band); else el.replaceChildren(...children)
  // the library's results on the same page are marked, or no longer are
  if (changed && el.isConnected && !lib.all().some(e => netOf(e.h))) findSoon()
}
// filled again in place; the button that had the focus keeps it, so rows that arrive do not move a remote or the keyboard away
function drawFinds () {
  const el = document.getElementById('netfind')
  if (!el) return
  const at = el.contains(document.activeElement) ? document.activeElement.dataset.k : null
  const open = el.querySelector('.nwords')?.open
  fillFinds(el)
  if (open) { const w = el.querySelector('.nwords'); if (w) w.open = true }
  if (!at) return
  const to = refocus([...el.querySelectorAll('[data-k]')].map(b => b.dataset.k), at)
  if (to) el.querySelector(`[data-k="${CSS.escape(to)}"]`).focus()
  else { el.tabIndex = -1; el.focus({ preventScroll: true }) }
}
addEventListener('pagehide', () => FIND.stop())

/* ---- networks beside torrents for plugins (plugin-networks.js decides): what the page does for it, in one place ---- */
const mayFetchNets = m => m.permissions.includes('networks') && m.networks.some(n => n.use.includes('fetch'))
const NETS = createPluginNetworks({
  now: Date.now,
  timers: { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: t => clearTimeout(t) },
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  bridge: engine.networks,
  facts: netFacts,
  alive: () => engine.mode === 'bridge' && engine.alive(),
  activation: PL.activation,
  emit: (pid, data) => PL.host?.emitTo(pid, 'networks', data),
  sheet: netSheet,
  take: takeNetItem,
  play: ({ h: hh, i }) => { playFile(hh, i) }, // agreed to in the sheet
  stop: async (hh, i) => { putTorrent(await engine.setMode(hh, i, 'stream')); afterCacheChange() },
  file: async (hh, i) => { if (!await readState()) throw new Error('the bridge did not answer'); return hadFile(hh, i) },
  had: (hh, i) => hadFile(hh, i),
  size: fmtBytes,
  changed: () => drawSearches()
})
engine.onNet(v => { if (v === null) NETS.tell(); else NETS.states(v); heardNets(v); FIND.states(statesOf(v)) })
engine.onDownloads(raw => NETS.downloads(raw))
function hadFile (hh, i) { const fs = fileCache(hh, i); return fs && { whole: fs.ready, mode: fs.mode } }
/** What the bridge made of a fetch: its state here, and the library's item with where it came from (`nw`). Never one without: that would be a torrent. */
function takeNetItem (whole, pid) {
  const item = { ...whole }
  delete item.nw // where it came from stays out of the bridge's state here
  putTorrent(item)
  keepItem(whole, { lib, entry: adoptEntry(item), by: pid })
  refreshCache().then(afterCacheChange)
}
const openNet = (pid, handle) => NETS.open(pid, handle).catch(err => toast(`${pluginName(pid)}: ${err.message}`, 'bad'))

/**
 * Mote's own sheet before anything is fetched from a network. m: the model of plugin-networks.js. null while another question is open; the
 * plugin's own panel gives way to it. Its buttons act half a second after they came and after the last press since, so that presses meant for the
 * plugin's screen never agree.
 */
function netSheet (m) {
  if (!$('#modal').hidden && !(PL.panel && panelShown(PL.panel))) return null
  let answer = () => {}
  const root = h('div', { class: 'netsheet' })
  const foot = h('div', { class: 'foot wraps' })
  const picks = new Map()
  const arm = createArm({ timers: { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: t => clearTimeout(t) }, set: on => { for (const b of foot.querySelectorAll('[data-act]')) b.disabled = !on } })
  const say = act => { if (arm.on || !act) answer(act && { act, picks: [...picks].filter(([, on]) => on).map(([file]) => file) }) }
  const draw = next => {
    m = next
    picks.clear()
    for (const r of m.rows) picks.set(r.file, r.picked !== false)
    const rest = h('p', { class: 'small' }); const sum = h('p', { class: 'small', role: 'status' })
    // which files go: all of them, or only the ticked ones
    const count = () => { const x = m.some && [...picks.values()].includes(false) ? m.some : m; rest.textContent = x.rest || ''; sum.textContent = x.sum || ''; rest.hidden = !x.rest; sum.hidden = !x.sum }
    root.replaceChildren(...[
      h('h3', { dir: 'auto' }, m.title), m.lead && h('p', {}, m.lead), h('p', { class: 'small', dir: 'auto' }, m.of),
      m.busy && h('p', { class: 'quietline', role: 'status' }, m.busy), m.problem && h('p', { class: 'notice', role: 'alert' }, m.problem),
      m.rows.length > 0 && h('ul', { class: 'netfiles', tabindex: '0', 'aria-label': 'files' }, m.rows.map(r => h('li', {}, r.picked == null
        ? h('span', { dir: 'auto' }, r.name)
        : h('label', { class: 'opt', dir: 'auto' }, h('input', { type: 'checkbox', checked: r.picked || null, onchange: ev => { picks.set(r.file, ev.target.checked); count() } }), r.name), h('span', { class: 'small' }, r.size)))),
      rest, sum].filter(Boolean))
    count()
    foot.replaceChildren(h('button', { class: 'btn sm sec', type: 'button', data: { k: 'net-no' }, onclick: () => say(null) }, 'cancel'),
      h('span', { class: 'acts' }, m.more && h('button', { class: 'btn sm sec', type: 'button', disabled: true, data: { k: 'net-more', pad: 'no', act: 'more' }, onclick: () => say('more') }, USE_TEXT.more),
        ...m.acts.map((a, i) => h('button', { class: 'btn sm' + (i ? ' sec' : ''), type: 'button', disabled: true, data: { k: 'net-' + a.id, pad: 'no', act: a.id }, onclick: () => say(a.id) }, a.label))))
    if (!root.closest('.dlg')?.contains(document.activeElement)) foot.querySelector('button')?.focus({ preventScroll: true })
    arm.start()
  }
  draw(m)
  const shut = modal(root, foot)
  for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, arm.touch, true)
  root.closest('.dlg').addEventListener('closed', () => {
    arm.stop(); answer(null)
    for (const ev of ['pointerdown', 'keydown']) removeEventListener(ev, arm.touch, true)
  }, { once: true })
  foot.querySelector('button').focus({ preventScroll: true })
  return { next: () => new Promise(resolve => { answer = resolve }), show: draw, close: () => { if (root.isConnected) shut() } }
}

// Free proxies for plugins (plugin-proxy.js decides): what the page does for it.
const PROXIES = createPluginProxy({ now: Date.now, activation: PL.activation, gate: () => gateHere(), test: engine.testProxies, sheet: proxySheet })
/**
 * Mote's own question before a proxy that a plugin suggested is used. null while another one is open; the plugin's own panel gives way.
 * Its buttons act as those of netSheet do. What went wrong stands in it, and the plugin hears no more than that it failed.
 */
function proxySheet ({ host, port, plugin, by }) {
  if (GT.trying || (!$('#modal').hidden && !(PL.panel && panelShown(PL.panel)))) return null
  let done = () => {}; let busy = false; let over = false
  const answer = new Promise(resolve => { done = v => { over = true; resolve(v) } })
  const msg = h('p', { class: 'small gate-msg', role: 'status' })
  const no = h('button', { class: 'btn sm sec', type: 'button', data: { k: 'proxy-no' }, onclick: () => shut() }, PROXY_TEXT.no)
  const use = h('button', { class: 'btn sm', type: 'button', disabled: true, data: { k: 'proxy-use', pad: 'no' }, onclick: async () => {
    if (!arm.on || busy || over) return
    busy = true; arm.stop(); use.disabled = true
    setText(msg, GATE_TEXT.proxyTrying)
    const text = await askGate('proxy', { host, port, by }, true)
    busy = false; done(text ? 'failed' : 'set')
    if (!root.isConnected) { if (text) toast(text, 'bad'); return }
    if (!text) return shut()
    msg.classList.add('bad'); setText(msg, text); use.remove(); setText(no, PROXY_TEXT.close); no.focus({ preventScroll: true })
  } }, PROXY_TEXT.use)
  const arm = createArm({ timers: { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: t => clearTimeout(t) }, set: on => { use.disabled = !on } })
  const root = h('div', { class: 'gate-sheet' }, h('h3', {}, PROXY_TEXT.title), h('p', { dir: 'auto' }, PROXY_TEXT.from(`${host}:${port}`, plugin)),
    h('p', {}, PROXY_TEXT.who), h('p', {}, PROXY_TEXT.tries), h('p', {}, PROXY_TEXT.soon), msg)
  const shut = modal(root, h('div', { class: 'foot wraps' }, no, h('span', { class: 'acts' }, use)))
  arm.start()
  for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, arm.touch, true)
  root.closest('.dlg').addEventListener('closed', () => {
    arm.stop(); if (busy) toast(GATE_TEXT.proxyClosed); else if (!over) done('declined')
    for (const ev of ['pointerdown', 'keydown']) removeEventListener(ev, arm.touch, true)
  }, { once: true })
  no.focus({ preventScroll: true })
  return { answer, close: () => { if (root.isConnected && !busy) shut() } }
}

// A search a plugin made after a press goes out under the owner's name: said for as long as it runs, over any view.
function drawSearches () {
  const all = NETS.lines()
  let el = $('#netline')
  if (!all.length) return el?.remove()
  if (!el) askbar.append(el = h('div', { id: 'netline', class: 'netline', role: 'status' }))
  el.replaceChildren(...all.map(t => h('p', { dir: 'auto' }, icon('plug'), ' ', t)))
}
function searchesMade (pid) {
  const all = NETS.asked(pid)
  return all.length > 0 && h('details', {}, h('summary', {}, USE_TEXT.asked(all.length)), h('ul', { class: 'paccess' }, all.map(x => h('li', { dir: 'auto' }, `${x.name}: ${quoted(x.query)}`))))
}
// Install or update after the user agreed to exactly what this package asks for. opts.settings: values
// that came with it (a library file; left: the names of keys that file left out): applied to a new install, and to an installed plugin only when chosen.
// motes: what your other Motes say of it (plugin-hints.js). again: the dialog comes back, with the ticks it had, because the installed one stored something meanwhile.
async function offerPackage (pkg, source, opts = {}) {
  const { settings = null, left = null, again = null, motes = null } = opts
  const m = pkg.manifest
  const cur = PL.host.get(m.id)
  if (cur?.state === 'changed') { toast(`${cur.rec.name}: ${cur.reason}`, 'bad'); return }
  if (cur && cur.rec.sha256 === pkg.sha256) { toast(`${m.name} ${m.version} is already installed.`); return }
  const taken = cur ? [] : newNameProblems(m, source)
  if (taken.length) return refused(m.name, taken)
  const diff = cur ? grantDiff(cur.rec.granted, m) : null
  const { lost, kept, absent, brings } = cur
    ? updatePlan(cur.rec, m, source, { settings, left })
    : { lost: [], kept: [], absent: keysMissing(m, settings, left), brings: settingsToTake(m, settings) }
  const withSettings = Object.keys(brings).length > 0
  // what the installed one stored for itself, when this copy is from another source: handed over only if the user says so
  const data = cur && !sameKeeper(source, cur.rec.source)
    ? await PL.store.kv(m.id, cur.rec.data).stored().then(u => u.names.length ? u : null, () => ({ bytes: null, names: [] }))
    : null
  const nets = m.networks.length ? await netFacts() : {}
  const gone = cur ? await netsGoing(m.id, m.networks) : null // networks this version drops
  const at = PL.host.get(m.id)
  if (at?.rec !== cur?.rec || (cur && at.state === 'changed')) return offerPackage(pkg, source, opts) // changed while that was read
  const model = consentModel(m, source, {
    data,
    nets,
    again: !!again,
    hint: hintWords(motes, pkg),
    update: diff,
    replaces: cur ? { name: cur.rec.name, version: cur.rec.version, source: cur.rec.source } : null,
    settings: withSettings,
    keys: { lost: lost.length, kept: kept.length, absent: absent.length }
  })
  const choice = model.settingsChoice && h('input', { type: 'checkbox', id: 'pin-settings', checked: again?.settings || null })
  const hand = model.dataChoice && h('input', { type: 'checkbox', id: 'pin-data', 'aria-describedby': 'pin-data-note', onchange: () => label() })
  // while the data is not handed over, the button itself says what it deletes
  const label = () => { const b = $('#pin-go'); if (b && model.confirmDrop) { b.textContent = hand.checked ? model.confirm : model.confirmDrop; b.classList.toggle('danger', !hand.checked) } }
  const go = async () => {
    const take = withSettings && (!choice || choice.checked) ? brings : null
    try {
      const granted = grantOf(m)
      if (cur) await PL.host.update(pkg, { source, granted, settings: take, retype: absent, keepData: !!hand?.checked, seen: data?.names })
      else await PL.host.install(pkg, { source, granted, settings: take, retype: absent })
      PL.failed = null
      await gone?.() // after the update: one that fails keeps its networks
      await diskQueue(async () => {
        PL.sync = await mirrorInstall(diskTransport(), { id: m.id, sha256: pkg.sha256, zip: pkg.zip }, PL.sync)
        await saveMeta('sync', PL.sync)
      })
      PL.offers = PL.offers.filter(o => o.id !== m.id)
      clearResults()
      toast(doneWords(m, { replaced: !!cur, data: !!data, kept: !!hand?.checked }))
      showPlugins({ quiet: true })
      if (pageRoute().view === 'backup') showBackup({ quiet: true })
    } catch (err) {
      // more was stored than the dialog knew of: nothing was changed, ask with what is there now
      if (err.code === 'ask') return offerPackage(pkg, source, { ...opts, again: { settings: !!choice?.checked } })
      toast(err.message, 'bad')
    }
  }
  // for a plugin with networks the long sentences stand in one fold, and in sight what decides it (networks.js)
  const net = model.networks.length > 0
  const inSight = model.permissions.filter(p => !net || p.id !== 'networks')
  const perms = l => h('ul', { class: 'paccess' }, l.map(p => h('li', {}, p.text, p.added && h('span', { class: 'chip' }, 'new'))))
  const note = h('p', { class: 'small' }, model.note)
  const way = h('div', {})
  confirmBox(model.title, [
    h('p', {}, model.description),
    h('dl', { class: 'pfacts' }, model.facts.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    ...model.warnings.map(w => h('p', { class: 'notice', role: 'alert' }, w)),
    model.hint && h('p', { class: 'small', data: { k: 'pin-hint' } }, model.hint),
    model.nothing
      ? h('p', {}, 'It asks for no access.')
      : inSight.length > 0 && h('div', {}, h('p', {}, cur ? 'It may:' : 'It asks to:'), perms(inSight)),
    model.hosts.length > 0 && h('div', {}, h('p', {}, 'Sites it may contact:'), h('ul', { class: 'paccess mono' }, model.hosts.map(x => h('li', {}, x.host, x.added && h('span', { class: 'chip' }, 'new'))))),
    ...netParts(model.networks),
    model.networks.some(b => b.address) && way,
    net ? netMore(model, perms(model.permissions.filter(p => p.id === 'networks')), note) : note,
    choice && h('label', { class: 'opt', for: 'pin-settings' }, choice, model.settingsChoice),
    model.settingsNote && h('p', { class: 'small' }, model.settingsNote),
    hand && h('label', { class: 'opt', for: 'pin-data' }, hand, model.dataChoice),
    hand && h('p', { class: 'small', id: 'pin-data-note' }, model.dataNote)
  ].filter(Boolean), [{ label: model.confirm, id: 'pin-go', padNo: true, run: go }])
  label()
  if (!net) return
  $('#modal').firstElementChild.scrollTop = 0 // the focus on its last line scrolled past what is to be read
  // what others see of the address follows the way while this is open, as on a link's card
  let went = null
  const tell = () => {
    const seen = othersSee(gateHere())
    if (went !== JSON.stringify(seen)) { went = JSON.stringify(seen); way.replaceChildren(wayLine(h, seen, { glyph: wayGlyph, hold: ev => gateAct('vpn', ev) })) }
  }
  tell()
  NS.sheet = tell
  $('#modal').firstElementChild.addEventListener('closed', () => { if (NS.sheet === tell) NS.sheet = null })
}

/* ---- the card of a network's own link (netlink.js decides and words, netlink-view.js draws) ---- */
const NETCARD = createNetCard({
  connected: () => engine.mode === 'bridge' && engine.alive(),
  info: () => engine.bridgeInfo().catch(e => { if (e.status === 404) return null; throw e }),
  read: link => engine.networks.link(link),
  browse: body => engine.networks.browse(body),
  items: body => engine.networks.items(body),
  facts: netFacts,
  own: () => netAt().own,
  way: () => othersSee(gateHere()),
  named: id => isNamed(id, PL.host?.list() || []),
  choose: again => meetsChoice(again),
  pressed: () => readNetsNow(),
  take: takeNetItem,
  play: (hh, i) => { playFile(hh, i) }, // the press was for this
  say: text => toast(text),
  elsewhere: q => { openFind({ text: q }); askPlugins(); FIND.look(q) },
  changed: () => drawCard(),
  closed: () => CARD.shut?.()
})
const CARD = { shut: null, root: null, waits: false, sig: '', acts: '', arm: null, words: null }
const cardDraw = netCardView(h, {
  act: id => {
    if (id === 'cancel') return NETCARD.close()
    if (!CARD.arm?.on) return
    if (id === 'open') return NETCARD.press()
    if (id === 'again') return NETCARD.again()
    if (id === 'update') { NETCARD.close(); return pressUpdate() }
    NETCARD.fetch(id === 'play' ? 'warm' : 'keep')
  },
  into: folder => NETCARD.into(folder),
  back: () => NETCARD.back(),
  more: () => NETCARD.more(),
  pick: (file, on) => NETCARD.pick(file, on),
  look: words => NETCARD.look(words),
  glyph: () => wayGlyph(),
  hold: ev => gateAct('vpn', ev)
})
/** The header's own drawing of a VPN or a proxy (index.html), for a line that says what others see. */
const wayGlyph = () => $('#gate-mark .gglyph').cloneNode(true)
/** The dialog follows the card. It waits for a dialog that is open; a plugin's own panel gives way. */
function drawCard () {
  const m = NETCARD.model()
  if (!m) { if (!NETCARD.shown) CARD.shut?.(); return }
  if (!CARD.shut) {
    const box = $('#modal')
    if (!box.hidden && !(PL.panel && panelShown(PL.panel))) {
      if (CARD.waits) return
      CARD.waits = true
      box.firstElementChild?.addEventListener('closed', () => setTimeout(() => { CARD.waits = false; drawCard() }), { once: true })
      return
    }
    const root = CARD.root = h('div', { class: 'netsheet netcard' })
    CARD.arm = createArm({ timers: { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: t => clearTimeout(t) }, set: on => { for (const b of root.querySelectorAll('[data-act]')) b.disabled = !on } })
    const close = modal(root)
    Object.assign(CARD, { sig: '', acts: '', words: null })
    const shut = CARD.shut = () => { CARD.shut = null; CARD.arm.stop(); for (const ev of ['pointerdown', 'keydown']) removeEventListener(ev, CARD.arm.touch, true); close() }
    for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, CARD.arm.touch, true)
    // closed by the owner, or another dialog took its place: the card is over
    root.closest('.dlg').addEventListener('closed', () => { if (CARD.shut !== shut) return; CARD.shut = null; CARD.arm.stop(); for (const ev of ['pointerdown', 'keydown']) removeEventListener(ev, CARD.arm.touch, true); NETCARD.close() }, { once: true })
  }
  const root = CARD.root
  const sig = JSON.stringify(m)
  if (sig === CARD.sig) return
  CARD.sig = sig
  const at = root.contains(document.activeElement) ? document.activeElement.dataset.k : null
  const words = root.querySelector('[data-k="nl-words"]')?.value ?? null
  const scroll = root.querySelector('ul.netfiles')?.scrollTop || 0
  root.replaceChildren(...cardDraw(m, words))
  const list = root.querySelector('ul.netfiles'); if (list) list.scrollTop = scroll
  // a press meant for what stood here before never agrees to what stands here now
  const acts = m.acts.map(a => a.id).join()
  if (acts !== CARD.acts) { CARD.acts = acts; CARD.arm.start() } else if (!CARD.arm.on) for (const b of root.querySelectorAll('[data-act]')) b.disabled = true
  const to = (at && root.querySelector(`[data-k="${CSS.escape(at)}"]:not(:disabled)`)) || (!root.contains(document.activeElement) && root.querySelector('[data-k="nl-cancel"]'))
  if (to) to.focus({ preventScroll: true })
}

/* What plugins name as networks (networks.js), in one place: the facts for the dialog above and its blocks. */

// Asked only for a plugin that names one, and /net only of a bridge that says it has networks: any other is asked nothing new.
async function netFacts () {
  if (engine.mode !== 'bridge') return { bridge: 'none', speaks: [] }
  try {
    const info = await engine.bridgeInfo().catch(e => { if (e.status === 404) return null; throw e })
    if (tooOldForNets(info)) return { bridge: 'old', speaks: [] }
    const speaks = networksOf(info) || []
    if (!speaks.length) return { bridge: 'ok', speaks, drivers: [], states: [] }
    const [drivers, states] = await Promise.all([engine.networks.drivers(), engine.networks.get().catch(() => null)])
    return { bridge: 'ok', speaks, drivers: driversOf(drivers), states: statesOf(states), raw: states }
  } catch { return { bridge: 'silent', speaks: [] } }
}
/* ---- networks in the settings: their rows under "this mote", the sign-in, the account, the mark (netsettings.js decides and words) ---- */
// states: the bridge's last word (each message of the stream has it); drivers, speaks: asked once for a connection, and only when a plugin
// names a network or one is on; busy: ids whose press the bridge has not answered; sheet: draws the open sheet anew
const NS = { turn: 0, at: 0, states: null, drivers: [], speaks: [], bridge: '', said: '', asking: false, busy: new Set(), sheet: null, older: new Map(), allowed: new Set(), seen: {}, seenAsked: '', seenTurn: 0, offered: NETWORKS_OFFERED }
// a network the bridge shows something of, though no plugin here names it: a login there, on, or shared
const keptThere = n => !!(n.on || n.account || n.shares)
// and, once networks are offered, one the bridge keeps something of; until then only what a plugin names, or what is shared
const namesNets = () => !!PL.host?.list().some(p => p.rec.enabled && p.rec.manifest.networks?.length) || (NETWORKS_OFFERED && !!NS.states?.some(keptThere))
function resetNets () { sayNetworks(false); resetShared(); WRITERS.reset(); NS.older.clear(); NS.allowed.clear(); Object.assign(NS, { turn: NS.turn + 1, states: null, drivers: [], speaks: [], bridge: '', asking: false, seen: {}, seenAsked: '', seenTurn: NS.seenTurn + 1 }); lookNets() }
function heardNets (v) {
  // back again, perhaps as a newer one: what it knows is asked anew, and what is shown stays until it has answered
  if (v === null) { NS.bridge = ''; SH.sent.clear(); SH.told = false; WRITERS.reset() } else if (NS.bridge === 'silent' && Date.now() - NS.at > 10000) NS.bridge = ''
  if (v === null) return lookNets()
  NS.states = readNets(v) || NS.states
  sayNetworks(NS.states?.length)
  for (const n of NS.states || []) if (n.state === 'ready' || !n.account) NS.older.delete(n.id)
  lookNets()
}
function lookNets () {
  if (engine.mode === 'bridge' && engine.alive() && !NS.bridge && !NS.asking && (namesNets() || NS.states?.some(n => n.shares))) askNets()
  drawNets()
}
async function askNets () {
  const mine = NS.turn; NS.asking = true
  const f = await netFacts()
  if (mine !== NS.turn) return
  const was = NS.said; NS.said = f.bridge
  Object.assign(NS, { at: Date.now(), asking: false, bridge: f.bridge, speaks: f.speaks, drivers: f.drivers || [], states: NS.states || readNets(f.raw) })
  sayNetworks(NS.states?.length)
  drawNets()
  // a plugin's row says when the bridge is too old for its network; a dialog that is open goes first
  if ((was === 'old') === (f.bridge === 'old') || pageRoute().view !== 'plugins') return
  const draw = () => showPlugins({ quiet: true })
  if ($('#modal').hidden) draw(); else $('#modal').firstElementChild?.addEventListener('closed', () => setTimeout(draw), { once: true })
}
/** What a press or a sheet has to know at once, not a second later. -> the states, or null */
async function readNetsNow () { const mine = NS.turn; const raw = await engine.networks.get().catch(() => null); const v = readNets(raw); if (v && mine === NS.turn) { NS.states = v; NS.seen = readSeen(raw); drawNets() } return v }
// own: null while the bridge has not said whether this is its own computer
const netAt = () => ({ gate: gateHere(), own: ownPage() || (!gateHere() || gateHere().brief ? null : false), alive: engine.alive(), bridge: NS.bridge, speaks: NS.speaks, seen: NS.seen, now: Date.now() / 1000 })
// nothing of a network's row beside a bridge too old for one, nor before the first answer says which it is
const netList = () => engine.mode === 'bridge' && PL.host && NS.bridge !== 'old' && (NS.bridge || NS.speaks.length) && (namesNets() || NS.states?.some(n => n.shares)) ? netsOf(PL.host.list(), NS) : []
const netNow = id => netList().find(n => n.id === id)
// the schemes of this bridge's drivers, or null while they were not asked for (codec.js netLink)
const netSchemes = () => NS.drivers.length ? NS.drivers.map(d => d.link?.scheme).filter(Boolean) : null
const netName = r => r.said ? quoted(r.name) : r.name
// The address a network sees is only in GET /net: asked once for each sign-in, on the bridge's own computer, while its row shows
function askSeen () {
  const key = netAt().own === true ? (NS.states || []).filter(n => n.state === 'ready').map(n => [n.id, n.since, n.via].join()).join('|') : ''
  if (key === NS.seenAsked) return
  // signed in anew, or no longer: what was asked or heard before is of another sign-in
  NS.seenAsked = key
  NS.seen = {}
  const mine = ++NS.seenTurn
  if (key) engine.networks.get().then(raw => { if (mine === NS.seenTurn) { NS.seen = readSeen(raw); drawNets() } }, () => { if (mine === NS.seenTurn) NS.seenAsked = '' })
}
/** The section under the uses; nothing while no network appears. */
function netSection () {
  askSeen()
  const rows = netList().map(n => netRow(n, netAt()))
  return rows.length > 0 && h('section', { class: 'nets', id: 'nets', tabindex: '-1', 'aria-labelledby': 'nets-h', data: { pad: 'no' } }, h('h2', { class: 'bh', id: 'nets-h' }, NETSET_TEXT.head),
    h('div', { class: 'uses' }, rows.map(r => h('div', { class: 'use', data: { net: r.id } }, h('div', {}, h('b', { dir: 'auto' }, netName(r)), netState(r),
      r.acts.length > 0 && h('p', { class: 'uact' }, r.acts.map((a, i) => h('button', { class: i ? 'link' : 'btn sm sec', type: 'button', 'aria-disabled': NS.busy.has(r.id) ? 'true' : null, 'aria-label': `${a.label}: ${netName(r)}`, data: { k: `net:${r.id}:${a.id}` }, onclick: ev => netAct(r.id, a.id, ev) }, a.label))), netWriters(r.id))))))
}
const netState = r => h('p', { class: 'ustate ' + r.state, dir: 'auto' }, h('span', { class: 'dot ' + ({ works: 'live', off: 'none' }[r.state] ?? 'warn'), 'aria-hidden': 'true' }), h('b', {}, r.label), ' ', r.words)
/* ---- the one notice after the first song from a network where Mote made the name ---- */
// id: whose notice is up; done: answered here; told: the bridge knows it was seen
const FIRST = { id: null, el: null, watch: null, done: new Set(), told: false }
function firstNotice () {
  const nets = netList()
  // once seen it stays until it is answered, though the bridge no longer asks for it
  const n = FIRST.id ? nets.find(x => x.id === FIRST.id && x.now?.on && !x.now.shares && (x.now.first || FIRST.told)) : firstDue(nets.filter(x => !FIRST.done.has(x.id)))
  // never over a film in full screen or a sheet, and only on the computer Mote runs on
  const show = !!n && netAt().own === true && !document.fullscreenElement && $('#modal').hidden
  if (!show) return dropFirst()
  if (FIRST.el && FIRST.id === n.id) return
  dropFirst()
  if (FIRST.id !== n.id) FIRST.told = false
  FIRST.id = n.id
  const answer = see => {
    FIRST.watch?.close()
    FIRST.done.add(n.id); dropFirst(); FIRST.id = null
    if (see) location.hash = href.list('music', { f: 'share' })
  }
  FIRST.el = h('div', { class: 'firstcard', role: 'status', data: { pad: 'no' }, onkeydown: ev => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); answer(false) } } },
    h('button', { class: 'link firstx', type: 'button', 'aria-label': 'close', data: { k: 'first-x' }, onclick: () => answer(false) }, '×'),
    h('p', { dir: 'auto' }, NETSET_TEXT.firstSong(netName(n))),
    h('p', { class: 'uact' }, h('button', { class: 'btn sm', type: 'button', data: { k: 'first-see' }, onclick: () => answer(true) }, NETSET_TEXT.seeShare),
      h('button', { class: 'btn sm sec', type: 'button', data: { k: 'first-no' }, onclick: () => answer(false) }, NETSET_TEXT.notNow)))
  askbar.append(FIRST.el)
  const id = n.id
  FIRST.watch = watchNotice({
    shows: () => !document.hidden && !!FIRST.el?.isConnected,
    tell: () => engine.networks.asked(id).then(() => { FIRST.told = true; return true }, () => false)
  })
}
function dropFirst () {
  if (!FIRST.el) return
  const held = FIRST.el.contains(document.activeElement)
  FIRST.watch?.stop(); FIRST.el.remove(); FIRST.el = FIRST.watch = null
  if (held) view.focus({ preventScroll: true })
}
document.addEventListener('fullscreenchange', () => firstNotice())
new MutationObserver(() => firstNotice()).observe($('#modal'), { attributes: true, attributeFilter: ['hidden'] })
/** A network got its name, or lost it: what carries a mark is drawn anew. */
function marksNamed () {
  const named = JSON.stringify([...factsNamed(netList())].map(([id, f]) => [id, f.name, f.sources]))
  if (named === MARKS.named) return
  Object.assign(MARKS, { named, draw: null })
  if (!marks().on) return
  if (S.cur) renderTorrent(); else refreshSection(true)
  drawNow()
}
function drawNets () {
  NETCARD.poke()
  firstNotice()
  header({ net: netMarkOf(netList(), { alive: engine.alive(), gate: gateHere() }) })
  marksNamed()
  NS.sheet?.()
  sharingNow()
  allowSearch()
  const was = document.getElementById('nets')
  if (pageRoute().view !== 'mote' || !UC.read) return
  const now = netSection() || null
  if (!was || !now) { if (!was !== !now && $('#modal').hidden && !UC.busy) { UC.sig = ''; showMote({ quiet: true }) } return }
  // the buttons stay while they are the same ones: words that change with the time never take a press away
  const shape = el => [...el.querySelectorAll('[data-net]')].map(x => [x.dataset.net, x.querySelector('b').textContent, x.querySelector('.uwrote')?.textContent, ...[...x.querySelectorAll('button')].map(b => b.dataset.k + b.textContent + b.getAttribute('aria-disabled'))].join()).join('|')
  if (shape(was) === shape(now)) {
    for (const el of was.querySelectorAll('[data-net]')) { const a = el.querySelector('.ustate'); const b = now.querySelector(`[data-net="${el.dataset.net}"] .ustate`); if (a.outerHTML !== b.outerHTML) a.replaceWith(b) }
    return
  }
  const inIt = was.contains(document.activeElement); const fk = inIt && focusKeyOf(document.activeElement)
  was.replaceWith(now)
  if (inIt) ((fk && byFocusKey(fk)) || now).focus({ preventScroll: true })
}
function netAct (id, what, ev) {
  if (secondClick(ev) || NS.busy.has(id)) return
  const n = netNow(id); if (!n) return
  if (what === 'signin') return netSignIn(id)
  if (what === 'account') return netAccount(id)
  if (what === 'choose') return gateAct('choose', ev)
  if (what === 'gate') return gateAct('more', ev)
  if (what === 'bridge') return pressUpdate()
  if (what === 'forget') return netForget(id, true)
  if (what === 'delete') return netForget(id, 'left')
  if (what === 'again' && n.now?.state === 'off') what = 'on' // a login that waits is tried again so, too
  const ask = { // without a login there is none to try again: it is turned off and on
    anew: async () => { await engine.networks.off(id); await engine.networks.on(id, true) },
    on: () => engine.networks.on(id), off: () => engine.networks.off(id), again: () => engine.networks.again(id),
    share: () => engine.networks.share(id, true), unshare: () => engine.networks.share(id, false), looked: engine.networks.looked }[what === 'again' && n.facts?.account === 'none' ? 'anew' : what]
  return netDo(id, what, ask)
}
/** Asks the bridge for one change of a network. -> null when it is done, else why not (netError) */
async function netDo (id, what, ask, quiet = false) {
  const n = netNow(id)
  NS.busy.add(id); drawNets()
  let no = null
  try { await ask() } catch (err) { no = netError(err, n, { what, gate: gateHere() }) }
  await readNetsNow()
  NS.busy.delete(id); drawNets()
  if (quiet) return no
  if (no) toast(no.text, 'bad'); else if (what === 'off' && n.now?.account) toast(NETSET_TEXT.out(n.name))
  return no
}
/* ---- what I share: one list for all networks (sharing.js decides and words) ---- */
// rows: the bridge's list; open: albums whose songs are shown; sent: what the bridge was told of names, told: since it answers; sig: what of the networks is drawn;
// deaf: an older bridge that takes no names; full: it had no room for all of them
const SH = { turn: 0, rows: null, sum: null, made: null, loading: false, stale: false, failed: false, open: new Set(), as: false, sent: new Map(), told: false, telling: null, timer: null, deaf: false, full: false, sig: '', files: null, busy: false, leaving: null }
function resetShared () { clearTimeout(SH.timer); SH.sent.clear(); Object.assign(SH, { turn: SH.turn + 1, rows: null, sum: null, made: null, loading: false, stale: false, failed: false, told: false, telling: null, deaf: false, full: false, sig: '', files: null, busy: false, leaving: null }) }
const onShared = () => { const r = pageRoute(); return r.view === 'music' && r.query?.f === 'share' }
const drawShared = () => { if (onShared()) refreshSection(true) }
/** The networks changed: their part of the page is drawn anew when it says something else, the list is read again when its length did. */
function sharingNow () {
  const can = sharers(netList())
  const sig = engine.alive() + JSON.stringify(can.map(n => [n.id, n.now.on, n.now.state, n.now.shares, n.now.share?.why, !!n.now.account])); const files = can.map(n => n.now.share?.songs).join()
  if (can.length && !SH.told) { SH.told = true; tellSoon(0) }
  const moved = sig !== SH.sig; const grew = files !== SH.files
  Object.assign(SH, { sig, files })
  if (!onShared()) { if (grew) SH.rows = null; return }
  if (grew && can.length) readShared(); else if (moved) drawShared()
}
function tellSoon (ms = 3000) { clearTimeout(SH.timer); SH.timer = setTimeout(tellNames, ms) }
/** Tells the bridge what of the library is music and how it is called: all of it once for a connection, then what changed. -> does it know all of them? */
function tellNames () {
  const mine = SH.turn
  SH.telling ||= tellThem(mine).finally(() => { if (mine === SH.turn) SH.telling = null })
  return SH.telling
}
async function tellThem (mine) {
  if (SH.deaf) return true
  if (!engine.alive() || !sharers(netList()).length) return false
  let any = false; let all = true
  try {
    for (const c of nameCalls(namesOf(localCat()), SH.sent)) {
      await engine.networks.names(c.body); if (mine !== SH.turn) return false
      for (const [hh, text] of c.told) SH.sent.set(hh, text)
      any = true; SH.full = false
    }
  } catch (err) {
    if (mine !== SH.turn) return false
    all = err?.status === 404
    if (all) SH.deaf = true; else if (err?.message === 'names-full') SH.full = true; else tellSoon(30000)
  }
  if (any && onShared()) readShared()
  return all
}
/** Before an artist is left out: a name that was just corrected is told first. false: the bridge did not take it in time. */
function namesTold (ms = 5000) {
  const now = async () => { await SH.telling; return tellNames() }
  return Promise.race([now(), new Promise(resolve => setTimeout(resolve, ms, false))])
}
lib.onChange(() => { if (SH.told) tellSoon() })
async function readShared () {
  const id = sharers(netList())[0]?.id; if (!id) return
  if (SH.loading) { SH.stale = true; return }
  const mine = SH.turn; SH.loading = true; SH.stale = false
  const rows = []
  try {
    const sum = await engine.networks.sum(id); if (mine !== SH.turn) return
    for (let after = ''; after !== null && rows.length < 400000;) { const v = await engine.networks.shared(id, after); if (mine !== SH.turn) return; rows.push(...v.items); after = v.items.length ? v.next : null }
    Object.assign(SH, { rows, sum, failed: false })
  } catch { if (mine !== SH.turn) return; SH.failed = true }
  SH.loading = false
  if (SH.stale) return readShared() // something changed while it was read
  drawShared()
}
function sharedList () {
  if (!SH.rows) return null
  const c = localCat()
  if (SH.made?.rows !== SH.rows || SH.made.c !== c) SH.made = { rows: SH.rows, c, list: shareList(c, SH.rows) }
  return SH.made.list
}
/** Leaves songs out, or shares them again. what: as sharing.js callsFor and backTries have it, name: whose, for the words; k: the button's key */
async function shareSet (what, share, ev, k) {
  if (SH.busy || secondClick(ev)) return
  SH.busy = true
  let sure = true
  if (what.artists && !share) { SH.leaving = k; drawShared(); sure = await namesTold() }
  let saved = true; const done = []; const rows = SH.rows; const names = namesOf(localCat())
  const run = async calls => { for (const call of calls) { const answer = call.artist ? await engine.networks.leaveArtist(call.artist, call.share) : await engine.networks.leave(call.at, call.share); done.push({ call, answer }); if (answer?.saved === false) saved = false } }
  try {
    let back = null
    try { await run(callsFor(what, share, rows, { names, sure })) } catch (err) {
      if (err?.message !== 'artist-left') throw err
      const tries = backTries(what, rows, names)
      for (back of tries) try { await run(back); break } catch (err) { if (err?.message !== 'artist-left' || back === tries.at(-1)) throw err }
    }
    const n = !what.artists || share ? 0 : sure ? tookOf(done, rows) : what.songs.filter(s => s.state === 'shared' || s.state === 'untold').length; const again = (back || []).filter(c => c.artist).map(c => c.artist)
    if (!saved) toast(share ? SHARING_TEXT.unsavedAgain : SHARING_TEXT.unsaved, 'bad'); else if (!sure) toast(SHARING_TEXT.artistOutHere(n, what.name), 'bad'); else if (again.length) toast(SHARING_TEXT.artistBack(again)); else if (n) toast(SHARING_TEXT.artistOut(n, what.name))
  } catch (err) { toast(shareError(err), 'bad') }
  SH.busy = false; SH.leaving = null
  await readShared(); readNetsNow()
}
/** whats: all that the sum spoke of, or the songs of one album. */
async function shareVouch (whats, ev) {
  if (SH.busy || secondClick(ev)) return
  SH.busy = true
  try { for (const what of whats) await engine.networks.vouch(what) } catch (err) { toast(shareError(err), 'bad') }
  SH.busy = false
  await readShared(); readNetsNow()
}
function shareView () {
  const nets = netList(); const own = netAt().own === true; const at = { alive: engine.alive(), gate: gateHere(), own }
  if (!SH.rows && !SH.loading && !SH.failed) readShared()
  const list = sharedList(); const head = headOf(nets, list, at); const places = placesOf(nets, own); const vouch = list && vouchOf(SH.sum, own)
  const go = (a, ev) => { if (secondClick(ev)) return; for (const id of a.ids) netAct(id, a.id) }
  const press = (what, songs, k, name) => { const p = pressOf(songs, own); return p && h('button', { class: 'link', type: 'button', data: { k: 'sh:' + k }, 'aria-label': `${SHARING_TEXT[p]}: ${name}`, onclick: ev => shareSet(what, p === 'again', ev, k) }, SHARING_TEXT[SH.leaving === k ? 'leaving' : p]) }
  const asRead = () => SH.as ? list.list.join('\n') : '' // thousands of lines, made only for who looks at them
  const song = (a, all, b, s) => h('li', {}, h('span', { dir: 'auto' }, s.title), s.state !== 'shared' && b.songs.some(x => x.state !== s.state) && h('small', {}, whyLine([s])), press({ songs: [s], by: a.names, all }, { songs: [s], shared: +(s.state === 'shared'), left: +(s.state === 'left') }, `${s.h}:${s.i}`, s.title))
  const album = (a, all, b) => {
    const open = SH.open.has(b.key)
    return h('div', { class: 'sh-album' + (b.shared ? '' : ' none') },
      h('div', { class: 'sh-row' }, h('div', { class: 'rmain' }, b.id ? h('a', { class: 'sh-t', href: href.album(b.artistId, b.id), dir: 'auto' }, b.title) : h('span', { class: 'sh-t', dir: 'auto' }, b.title), b.year && h('span', { class: 'n' }, ' ' + b.year), h('p', { class: 'small' }, b.line)),
        h('p', { class: 'uact' }, h('button', { class: 'link', type: 'button', data: { k: 'shs:' + b.key }, 'aria-expanded': String(open), 'aria-label': `${SHARING_TEXT.songs}: ${b.title}`, onclick: () => { if (open) SH.open.delete(b.key); else SH.open.add(b.key); drawShared() } }, SHARING_TEXT.songs),
          own && b.songs.some(s => s.state === 'untold') && h('button', { class: 'link', type: 'button', data: { k: 'shv:' + b.key }, 'aria-label': `${SHARING_TEXT.vouchOne}: ${b.title}`, onclick: ev => shareVouch(vouchCalls(b.songs), ev) }, SHARING_TEXT.vouchOne),
          press({ songs: b.songs, by: a.names, all }, b, b.key, b.title))),
      open && h('ul', { class: 'sh-songs' }, b.songs.map(s => song(a, all, b, s))))
  }
  return [h('section', { class: 'shared', data: { pad: 'no' } },
    h('div', { class: 'sec-h' }, h('h2', {}, SHARING_TEXT.head)),
    h('p', { class: 'ustate ' + head.is, role: 'status', dir: 'auto' }, h('span', { class: 'dot ' + ({ sharing: 'live', stopped: 'warn', waits: 'warn' }[head.is] || 'none'), 'aria-hidden': 'true' }), h('b', {}, head.word), ' ', head.text),
    h('p', { class: 'uact' }, head.act && h('button', { class: 'btn sm sec', type: 'button', data: { k: 'sh-head' }, onclick: ev => go(head.act, ev) }, head.act.label), h('a', { class: 'link', href: href.mote() }, SHARING_TEXT.toSettings)),
    places.length > 0 && [h('p', { class: 'small' }, SHARING_TEXT.later),
      SH.full && h('p', { class: 'notice' }, SHARING_TEXT.namesFull),
      places.length > 1 && [h('h3', { class: 'bh' }, SHARING_TEXT.where), h('div', { class: 'uses' }, places.map(p => h('div', { class: 'use' }, h('div', {}, h('b', { dir: 'auto' }, netName(p)), h('p', { class: 'small' }, p.text), p.act && h('p', { class: 'uact' }, h('button', { class: 'link', type: 'button', 'aria-label': `${p.act.label}: ${netName(p)}`, data: { k: 'shp:' + p.id }, onclick: ev => netAct(p.id, p.act.id, ev) }, p.act.label))))))],
      SH.failed && h('p', { class: list ? 'notice' : 'small', role: 'status' }, list ? SHARING_TEXT.failedOld : SHARING_TEXT.failed, ' ', h('button', { class: 'link', type: 'button', data: { k: 'sh-retry' }, onclick: () => { SH.failed = false; readShared(); drawShared() } }, SHARING_TEXT.retry)),
      !list ? !SH.failed && h('p', { class: 'small', role: 'status' }, SHARING_TEXT.loading)
        : [vouch && h('div', { class: 'notice' }, h('p', {}, vouch.text), h('p', { class: 'small' }, SHARING_TEXT.vouchWhy + ' ' + SHARING_TEXT.right), h('p', { class: 'uact' }, h('button', { class: 'btn sm sec', type: 'button', data: { k: 'sh-vouch' }, onclick: ev => shareVouch([{ all: vouch.all }], ev) }, SHARING_TEXT.vouch))),
            !own && list.artists.some(a => a.left) && h('p', { class: 'small' }, SHARING_TEXT.elsewhere),
            list.artists.map(a => { const all = a.albums.flatMap(b => b.songs); return h('section', { class: 'sh-artist' }, h('div', { class: 'sh-row' }, h('h3', { dir: 'auto' }, a.name), h('p', { class: 'uact' }, a.albums.length > 1 && press({ songs: all, artists: a.names, by: a.names, all, name: a.name }, { ...a, songs: all }, a.key, a.name))), a.albums.map(b => album(a, all, b))) }),
            list.list.length > 0 && h('details', { class: 'sh-as', open: SH.as || null, ontoggle: ev => { SH.as = ev.currentTarget.open; ev.currentTarget.lastChild.textContent = asRead() } }, h('summary', { data: { k: 'sh-as' } }, SHARING_TEXT.asRead), h('p', { class: 'small' }, SHARING_TEXT.never), h('pre', { dir: 'ltr' }, asRead()))]])]
}
function netForget (id, all = false) {
  const n = netNow(id); if (!n) return
  const m = forgetModel(n, all)
  confirmBox(m.title, m.lines.map(t => h('p', {}, t)), [{ label: m.yes, danger: true, padNo: true, run: async () => { if (!await netDo(id, 'forget', () => engine.networks.forget(id))) toast(m.done); netFocus(id) } }])
  $('#modal').firstElementChild.addEventListener('closed', () => setTimeout(netFocus, 0, id))
}
/** A sheet about one network. It goes when the network does, or when this page may no longer change it. follow: draws what changed. login: it is about an account. */
function netSheetOpen (id, box, { login, follow = () => {}, closed = () => {} }) {
  const close = modal(box)
  const look = () => {
    const n = netNow(id); const g = gateHere()
    if (!n?.facts || (login && g && !g.brief && !g.silent && !g.editable)) return close()
    follow(n)
  }
  NS.sheet = look
  box.closest('.dlg').addEventListener('closed', () => { if (NS.sheet === look) NS.sheet = null; closed(); setTimeout(netFocus, 0, id) })
  return close
}
/** After a sheet: the row it was opened from may have been drawn anew under it, and the keyboard would be nowhere. */
function netFocus (id) {
  if (!$('#modal').hidden || (document.activeElement && document.activeElement !== document.body)) return
  const at = document.getElementById('nets'); (at?.querySelector(`[data-net="${id}"] button`) || at)?.focus({ preventScroll: true })
}
/**
 * The sign-in, or the screen before a network without an account is turned on. No <form>, and the hints of a new password: a browser has
 * less reason to offer to save it. Whether one offers it all the same is the browser's to say. test/netsheet.test.js presses its buttons.
 */
function netSignIn (id) {
  const n = netNow(id); if (!n?.facts) return
  const m = signInModel(n); const f = n.facts
  const first = m.kinds.length ? beginWith(n, NS.older.get(id)) : null
  let kind = first && first.kind; let older = null
  // sent: the kind that was sent and has no outcome yet, as: that login without its password; turn: a call that was called off says nothing any more
  let busy = false; let open = true; let floor = null; let sent = null; let as = null; let typed = false; let naming = false; let turn = 0; let asked = null; let pinning = false
  const field = (label, name, more) => { const el = h('input', { name, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', data: { pad: 'no' }, ...more }); return [el, h('label', { class: 'field' }, h('span', {}, label), el)] }
  const [user, userRow] = field(NETSET_TEXT.name, 'net-user', { maxlength: f.nameForm?.max ?? 255, oninput: () => { typed = true } })
  if (first?.user) { user.value = first.user; typed = true }
  const [pass, passRow] = field(NETSET_TEXT.pass, 'net-pass', { type: 'password', autocomplete: 'new-password' })
  const msg = h('p', { class: 'small gate-msg', role: 'status' }); const ways = h('p', { class: 'uact' }); const notes = h('div', {}); const its = h('ul', {})
  const other = h('button', { class: 'link', type: 'button', onclick: () => propose(true) }, NETSET_TEXT.otherName)
  const line = t => h('p', { class: 'small' }, t); const fold = (more, ul = h('ul', {})) => { ul.replaceChildren(...more.lines.map(t => h('li', {}, t))); return h('details', {}, h('summary', {}, more.label), ul) }
  const choices = m.kinds.length > 1 && h('fieldset', { class: 'ways', 'aria-label': NETSET_TEXT.account }, m.kinds.map(k => h('label', { class: 'opt' }, h('input', { type: 'radio', name: 'net-kind', value: k.id, checked: k.id === kind || null, onchange: () => choose(k.id) }), h('span', {}, k.label, k.text && h('small', {}, k.text)))))
  // the way may change while this is open, and with it who reads the password
  const near = h('div', {}); let told = null
  const way = h('div', {}); let went = null
  const tell = now => {
    const { near: all, address } = signInModel(now)
    if (told !== all.join('\n')) { told = all.join('\n'); near.replaceChildren(...all.map(line)) }
    const seen = address ? othersSee(gateHere()) : null
    if (went !== JSON.stringify(seen)) { went = JSON.stringify(seen); way.replaceChildren(...(seen ? [wayLine(h, seen, { glyph: wayGlyph, hold: ev => gateAct('vpn', ev) })] : [])) }
  }
  tell(n)
  const press = h('button', { class: 'btn sm', type: 'button', data: { k: 'net-go' }, onclick: ev => go(ev) }, m.press)
  const say = (text, bad = false, acts = []) => {
    msg.classList.toggle('bad', bad); setText(msg, text)
    ways.replaceChildren(...acts.map(a => h('button', { class: 'btn sm sec', type: 'button', data: { k: 'net-' + a.id }, onclick: ev => { if (secondClick(ev)) return; if (a.id === 'cancel') return cancel(); if (busy) return; if (a.id === 'again') { close(); netAct(id, 'again', ev) } else netAct(id, a.id, ev) } }, a.label)))
    if (text) msg.scrollIntoView({ block: 'nearest' })
  }
  const give = m.share && h('input', { type: 'checkbox', id: 'net-share', checked: m.share.on || null, 'aria-describedby': 'net-share-n', onchange: () => named() })
  const named = () => { setText(press, !m.share || give.checked ? m.press : m.pressNot) }
  const sum = h('p', { class: 'small' })
  // what was sent stays as it is while it is asked, so nothing else can look chosen; cancel is the way out
  const wait = on => { busy = on; if (choices) choices.disabled = on; if (give) give.disabled = on; user.readOnly = pass.readOnly = on; if (on) press.setAttribute('aria-disabled', 'true'); else press.removeAttribute('aria-disabled') }
  const waiting = text => { if (msg.textContent !== text || !ways.children.length) say(text, false, [{ id: 'cancel', label: NETSET_TEXT.cancel }]) }
  async function propose (asked = false) {
    if (naming || busy) return
    naming = true
    const got = await engine.networks.name(id).then(r => typeof r?.user === 'string' ? { user: r.user } : { text: NETSET_TEXT.typeName }, err => netError(err, n, { what: 'name', gate: gateHere() }))
    naming = false
    if (!open || kind !== 'kept' || sent) return
    if (got.user) { if (asked || !typed) { user.value = got.user; typed = false } } else say(got.text, asked)
  }
  function draw () {
    userRow.hidden = !kind || kind === 'fresh'; passRow.hidden = kind !== 'own'
    if (kind !== 'own') pass.value = ''
    const k = m.kinds.find(k => k.id === kind); if (!k) return
    const said = k.notes.map(line)
    if (kind === 'kept') { if (!said.length) said.push(line('')); said[0].append(' ', other) }
    notes.replaceChildren(...said)
    its.replaceChildren(...[...k.more, ...m.more.lines].map(t => h('li', {}, t)))
  }
  function choose (k) {
    if (busy) return
    kind = k; sent = null; say('')
    if (k === 'kept' && !typed) { user.value = ''; propose() }
    if (k === 'own' && !typed) user.value = ''
    draw()
  }
  async function go (ev) {
    if (busy || (ev && secondClick(ev))) return
    const { body, error, field: at } = kind ? loginBody(kind, { user: user.value, pass: pass.value }, f, !!give?.checked) : {}
    if (error) { say(error, true); return (at === 'pass' ? pass : user).focus() }
    pass.value = ''; wait(true); sent = null; as = kind && { kind, user: body.user }; older = as && (olderOf(netNow(id), as) || NS.older.get(id) || null); waiting(NETSET_TEXT.asking)
    const mine = ++turn
    let no = null
    try { await (asked = kind ? engine.networks.account(id, body) : engine.networks.on(id, true)) } catch (err) { no = netError(err, netNow(id) || n, { what: kind ? 'signin' : 'on', gate: gateHere() }) }
    if (body?.pass) body.pass = ''
    if (mine !== turn) return
    if (no) {
      wait(false); readNetsNow()
      return open ? say(no.text + (kind === 'own' ? ' ' + NETSET_TEXT.passAgain : ''), true, no.acts) : toast(no.text, 'bad')
    }
    floor = null; sent = kind || 'on'
    await pin()
  }
  // from which `since` on the bridge speaks of what was sent: asked until it says so
  async function pin () {
    if (pinning) return
    const mine = turn
    pinning = true
    const now = (await readNetsNow())?.find(x => x.id === id)
    pinning = false
    if (mine !== turn || !now) return
    floor = now.since ?? 0
    if (open) follow(netNow(id))
  }
  /** Ends the waiting: the bridge stops too, or it would sign in behind the back of who called it off. */
  async function cancel () {
    if (!busy) return
    turn++; sent = null; say(NETSET_TEXT.cancelling); press.focus()
    // "off" after the login, never before it. A bridge that refused the login sent nothing and stays as it was, so then there is no "off"
    const refused = await Promise.resolve(asked).then(() => false, err => err?.status >= 400)
    let text = refused ? NETSET_TEXT.notSent(n.name) : kind ? NETSET_TEXT.cancelled(n.name, older?.on && older.user) : NETSET_TEXT.cancelledOn(n.name)
    if (!refused) try { await engine.networks.off(id); if (kind === 'kept' && older) NS.older.set(id, older) } catch { text = NETSET_TEXT.notCancelled(n.name) }
    readNetsNow(); wait(false)
    if (open) say(text); else toast(text)
  }
  function follow (now) {
    if (now) tell(now)
    if (!sent || !now) return
    if (floor === null) return pin()
    const o = outcomeOf(now, floor, netAt(), as)
    if (o.is === 'ready') return done(o.text)
    if (o.is === 'other') { sent = null; return close() } // its row says how it stands
    wait(o.is === 'wait')
    if (o.is === 'no') sent = null // from here on it stands in the row; typed anew it is another sign-in
    if (o.is === 'wait') waiting(o.text); else say(o.text + (o.is === 'no' && kind === 'own' ? ' ' + NETSET_TEXT.passAgain : ''), true)
  }
  function done (text) {
    const made = sent === 'kept'; sent = null
    if (!made) { close(); return toast(`${n.name}: ${text}`) }
    box.replaceChildren(h('h3', { id: 'net-sheet-h' }, m.title), h('p', { role: 'status' }, text), h('p', {}, NETSET_TEXT.made),
      h('div', { class: 'foot wraps' }, h('span', {}), h('span', { class: 'acts' }, h('button', { class: 'btn sm sec', type: 'button', onclick: () => close() }, 'close'), h('button', { class: 'btn sm', type: 'button', onclick: () => netAccount(id) }, NETSET_TEXT.see))))
    box.querySelector('button').focus()
  }
  const box = h('div', { class: 'gate-sheet netform', data: { pad: 'no' }, onkeydown: ev => { if (ev.key === 'Enter' && !ev.repeat && !ev.isComposing && ev.target.matches('input:not([type=radio])')) { ev.preventDefault(); go() } } },
    h('h3', { id: 'net-sheet-h' }, m.title), m.lead.map(line),
    choices,
    kind && [userRow, passRow], msg, ways, notes,
    m.share && h('div', { class: 'give' }, h('label', { class: 'opt', for: 'net-share' }, give, m.share.label), h('div', { id: 'net-share-n' }, sum, m.share.lines.map(line), line(m.share.right)), fold(m.share.more)),
    near, m.nothing && line(m.nothing),
    m.more && fold(m.more, its),
    way,
    h('div', { class: 'foot wraps' }, h('span', {}), h('span', { class: 'acts' }, h('button', { class: 'btn sm sec', type: 'button', onclick: () => close() }, 'close'), press)))
  draw()
  const close = netSheetOpen(id, box, { login: !!kind, follow, closed: () => { open = false; pass.value = '' } })
  if (kind) ((choices && choices.querySelector(`[value="${kind}"]`)) || user).focus(); else press.focus()
  if (kind === 'kept') propose()
  if (m.share) { named(); engine.networks.sum(id).then(v => { if (open) setText(sum, sumWords(v)) }, () => {}) }
}
/** The account that is there: its name, the password on a press, another one, or none any more. */
function netAccount (id) {
  const n = netNow(id); const m = accountModel(n); if (!m) return
  const code = h('code', { class: 'mono shown', hidden: true }); const note = h('p', { class: 'small gate-msg', role: 'status' })
  let timer = null; let open = true; let asking = false
  const hide = () => { clearTimeout(timer); code.textContent = ''; code.hidden = true; setText(note, ''); if (m.mayShow) show.textContent = NETSET_TEXT.show }
  const away = () => { if (document.hidden) hide() }
  const show = h('button', { class: 'btn sm', type: 'button', data: { k: 'net-show' }, onclick: async ev => {
    if (asking || secondClick(ev)) return
    if (!code.hidden) return hide()
    asking = true
    try {
      const { pass } = await engine.networks.show(id)
      if (!open || document.hidden) return
      code.textContent = pass; code.hidden = false; show.textContent = NETSET_TEXT.hide; setText(note, NETSET_TEXT.hides)
      timer = setTimeout(hide, 30000)
    } catch (err) { if (open) setText(note, netError(err, n, { what: 'show' }).text) } finally { asking = false }
  } }, NETSET_TEXT.show)
  const box = h('div', { class: 'gate-sheet netform', data: { pad: 'no' } }, h('h3', { id: 'net-sheet-h' }, m.title), m.user && h('p', {}, h('b', { dir: 'auto' }, m.user)), h('p', { class: 'small' }, m.text), code, note,
    h('p', { class: 'uact' }, h('button', { class: 'link', type: 'button', onclick: () => netSignIn(id) }, n.facts.makesName ? NETSET_TEXT.ownAccount : NETSET_TEXT.other), h('button', { class: 'link danger', type: 'button', onclick: () => netForget(id) }, NETSET_TEXT.forget)),
    h('div', { class: 'foot wraps' }, h('span', {}), h('span', { class: 'acts' }, h('button', { class: 'btn sm sec', type: 'button', onclick: () => close() }, 'close'), m.mayShow && show)))
  document.addEventListener('visibilitychange', away)
  const close = netSheetOpen(id, box, {
    login: true,
    // another account by now: what is shown is not its password
    follow: now => { const a = accountModel(now); if (!a || a.user !== m.user || a.mayShow !== m.mayShow) close() },
    closed: () => { open = false; hide(); document.removeEventListener('visibilitychange', away) }
  })
}
$('#net-mark').onclick = () => {
  const m = netMarkOf(netList(), { alive: engine.alive(), gate: gateHere() }); if (!m) return
  const close = modal(h('div', { class: 'gate-sheet netform', data: { pad: 'no' } }, h('h3', {}, m.word), h('p', { role: 'status' }, m.text), m.lines.map(t => h('p', { class: 'small' }, t)),
    h('div', { class: 'foot wraps' }, h('a', { class: 'link', href: href.list('music', { f: 'share' }), onclick: () => close() }, SHARING_TEXT.tab), h('span', { class: 'acts' }, h('button', { class: 'btn sm sec', type: 'button', onclick: () => close() }, 'close'),
      m.stop.length > 0 && h('button', { class: 'btn sm', type: 'button', onclick: () => { close(); for (const id of m.stop) netDo(id, 'unshare', () => engine.networks.share(id, false)) } }, NETSET_TEXT.unshare)))))
}

const netParts = blocks => blocks.map(b => h('section', { class: 'pnet', 'aria-label': b.title, data: { pnet: b.id } },
  h('h4', {}, b.title, b.added && h('span', { class: 'chip' }, 'new'), b.changed && h('span', { class: 'chip' }, 'changed')),
  h('p', {}, b.may, b.mayNew && h('span', { class: 'chip' }, 'new')),
  b.now && h('p', { class: 'notice' }, b.now),
  b.points.length > 0 && h('ul', { class: 'paccess' }, b.points.map(p => h('li', {}, p.text))),
  b.end && h('p', { class: 'notice' }, b.end)))
/** Everything else of an install dialog with networks, word for word. */
const netMore = (model, permission, note) => h('details', { class: 'pmore' }, h('summary', {}, NETWORK_TEXT.more),
  h('p', {}, NETWORK_TEXT.lead), permission,
  model.networks.map(b => h('div', {},
    model.networks.length > 1 && h('p', {}, b.title),
    h('p', { class: 'small' }, NETWORK_TEXT.says + ' ' + b.about),
    h('p', { class: 'small' }, NETWORK_TEXT.may),
    h('ul', { class: 'paccess' }, b.uses.map(u => h('li', {}, u.text, u.added && !b.added && h('span', { class: 'chip' }, 'new')))),
    b.facts.length > 0 && h('p', { class: 'small' }, NETWORK_TEXT.knows),
    b.facts.length > 0 && h('ul', { class: 'paccess' }, b.facts.map(t => h('li', {}, t))))),
  note)
const storedPlugins = () => storedNow(() => PL.store.list(), () => PL.host.list())
/**
 * A plugin goes, is turned off, or is replaced (next: the networks the new version names). Called before, for what it takes
 * with it; what it gives back, called after, tells the bridge that no plugin names those any more. Nothing is disconnected.
 */
async function netsGoing (id, next = null) {
  if (!PL.host.get(id)?.rec.manifest.networks?.length || (engine.mode !== 'bridge' && !HOST && !engine.savedPairing())) return async () => {}
  const last = lastOf(id, await storedPlugins(), next || []).map(n => n.id)
  const at = last.length && await bridgeSum()
  return async () => {
    if (!at) return
    await leftQueue(async () => { const all = await PL.store.meta.get('leftOn'); await saveLeft(leftWith(all, at, [...leftAt(all, at), ...last])) }).catch(() => toast('Mote could not note that the bridge has to be told', 'bad'))
    await endLeftOn([id])
  }
}
const leftQueue = serial()
const saveLeft = v => Object.keys(v).length ? PL.store.meta.set('leftOn', v) : PL.store.meta.delete('leftOn')
const bridgeSum = async () => { try { return HOST ? 'here' : await tokenSum(engine.liveToken() ?? engine.savedPairing().token) } catch { return null } } // null: no sums here (plain http)
// Networks whose last plugin left, told to the bridge once it answers: but for one that a plugin names again, here or (the packages
// on the bridge's disk that this browser has not got) in another browser. After each reading of its plugin store, and when one goes.
// gone: ids of plugins that just left, whose package may still lie on the bridge's disk.
const endLeftOn = (gone = []) => leftQueue(async () => {
  const all = await PL.store.meta.get('leftOn')
  const at = all && await bridgeSum()
  const speaks = leftAt(all, at).length && networksOf(await engine.bridgeInfo())
  if (!speaks) return
  const plugins = await storedPlugins()
  const go = leftAt(all, at).filter(id => speaks.includes(id) && !isNamed(id, plugins))
  const elsewhere = await namedElsewhere(go, { list: bridgePlugins.list, here: [...plugins.map(p => p.id), ...gone], read: async id => { const r = await fromZip(await bridgePlugins.get(id)); return r.ok ? r.pkg.manifest : null } })
  const r = await endLeft(go, elsewhere, { off: id => engine.networks.allow(id, false), same: async () => await bridgeSum() === at })
  if (r) await saveLeft(leftWith(all, at, r.still)) // else another bridge since
  await readNetsNow()
}).catch(err => console.warn('networks whose plugin left', err))
/** The bridge searches only where a page said that a plugin names the network: said from its own computer, once each. */
function allowSearch () {
  const nets = netList()
  for (const n of nets) if (n.now?.search) NS.allowed.delete(n.id)
  if (netAt().own !== true) return
  tellSearch(nets, NS.allowed, { allow: id => engine.networks.allow(id, true).then(readNetsNow), later: (f, ms) => setTimeout(f, ms) })
}
async function switchPlugin (p, box) {
  const on = box.checked
  const gone = on ? null : await netsGoing(p.id)
  await PL.host.setEnabled(p.id, on).catch(err => toast(err.message, 'bad'))
  await gone?.()
}

async function removePlugin (row) {
  const gone = await netsGoing(row.id)
  const model = removeModel(row)
  const also = model.added && h('input', { type: 'checkbox', id: 'prm-added' })
  const run = clear => () => take(clear)
  const take = async clear => {
    const p = PL.host.get(row.id)
    const drop = also?.checked ? lib.unopenedBy(row.id, onDiskByChoice) : []
    // nothing else is cleaned up unless the store really deleted it: a failed removal stays listed (stopped)
    // and can be repeated; one cut off by a closed tab is finished at the next start (plugin-store.js)
    try {
      if (!(await PL.host.remove(row.id))) { toast(`${row.name} was not removed: it is not installed`, 'bad'); showPlugins({ quiet: true }); return }
      PLUGIN_RETURNED.forget(row.id)
    } catch (err) { toast(err.code === 'changed' ? err.message : `${row.name} could not be removed: ${err.message}. Try again.`, 'bad'); showPlugins({ quiet: true }); return }
    await gone()
    if (clear) lib.clearAnnotations(row.id)
    for (const hh of drop) removeTorrent(hh, () => {})
    await diskQueue(async () => {
      PL.sync = await mirrorRemoval(diskTransport(), row.id, p?.rec.sha256 || '', PL.sync)
      await saveMeta('sync', PL.sync)
    })
    PL.usage.delete(row.id)
    PL.gone = PL.gone.filter(x => x !== row.id)
    clearResults()
    toast(`${row.name} removed`)
    showPlugins({ quiet: true })
  }
  confirmBox(model.title, [h('p', {}, model.body), model.notes && h('p', {}, model.notes), also && h('label', { class: 'opt', for: 'prm-added' }, also, model.added)].filter(Boolean),
    model.notes
      ? [{ label: 'remove, keep notes', run: run(false), danger: true }, { label: 'remove, clear notes', run: run(true), danger: true }]
      : [{ label: 'remove', run: run(false), danger: true }])
}

// Repositories: fetched through the bridge when one with /fetch is connected (no CORS limits), else
// directly without credentials. A repository on this machine (developing a plugin) is always fetched
// directly: the bridge refuses loopback addresses.
async function repoFetch (url, max) {
  const loop = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)
  if (!loop && engine.mode === 'bridge' && C.state?.fetch === true) {
    let res
    for (const wait of [0, ...RETRY_429]) {
      if (wait) await new Promise(resolve => setTimeout(resolve, wait))
      res = await bridgePlugins.fetch({ url, maxBytes: Math.max(1, Math.min(max, 8 * 1024 * 1024)), timeoutMs: 20000 })
      if (res.status !== 429) break
    }
    if (res.status !== 200) throw new Error(bridgeMessage(await res.text().catch(() => '')) || 'the bridge answered ' + res.status)
    const st = +res.headers.get('x-mote-status')
    if (st !== 200) throw new Error(`${url.split('/').slice(-2).join('/')}: ${st || 'no answer'}`)
    if (res.headers.get('x-mote-truncated') === '1') throw new Error(`${url.split('/').pop()} is too large`)
    const { bytes, truncated } = await readCapped(res.body, max) // the bridge caps it too; never trust one side alone
    if (truncated) throw new Error(`${url.split('/').pop()} is too large`)
    return bytes
  }
  let res
  try { res = await (loop ? fetch : goDirect)(url, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' }) } catch (e) { if (e.held) throw e; throw new Error(`could not reach ${new URL(url).host} (without the bridge the site must allow cross-origin requests)`, { cause: e }) }
  if (!res.ok) throw new Error(`${url.split('/').slice(-2).join('/')}: ${res.status}`)
  const { bytes, truncated } = await readCapped(res.body, max)
  if (truncated) throw new Error(`${url.split('/').pop()} is too large`)
  return bytes
}
function loadRepo (r) { r.reading = readRepo(r); return r.reading }
async function readRepo (r) {
  const done = refreshRepo(r, async () => {
    // the ref resolved to one commit first; the listing, the install and the consent all use it
    const { list, commit } = await readPinned(r.repo, repoFetch)
    return { list, commit }
  })
  showPlugins({ quiet: true })
  if (await done) showPlugins({ quiet: true })
}
async function addRepo (text) {
  const repo = parseRepo(text)
  if (!repo) { toast('Not a repository address. Use github.com/owner/repo, gitlab.com/group/project or an https address.', 'bad'); return }
  if (PL.repos.some(r => canonRepo(r.repo.address) === canonRepo(repo.address))) { toast('That repository is already added.'); return }
  const r = { address: repo.address, repo, list: null, error: null }
  PL.repos.push(r)
  await saveMeta('repos', PL.repos.map(x => x.address))
  loadRepo(r)
}
async function removeRepo (r) {
  PL.repos = PL.repos.filter(x => x !== r)
  await saveMeta('repos', PL.repos.map(x => x.address))
  showPlugins({ quiet: true })
}
// hinted: the way here was a hint of another Mote (reviewHint).
async function installFromRepo (r, entry, hinted = false) {
  try {
    const res = await assemble(r.commit ? pinnedRepo(r.repo, r.commit) : r.repo, entry, repoFetch) // the listing's commit
    if (!res.ok) return refused(entry.id, res.errors)
    const now = hinted ? hintNow(entry.id, hintsNow(), PL.host.list().map(p => p.id)) : { stop: null, motes: null }
    if (now.stop) return toast(now.stop)
    offerPackage(res.pkg, { kind: 'repo', address: r.repo.address, path: entry.path, commit: r.commit || null }, { motes: now.motes })
  } catch (err) { toast(`${entry.id}: ${err.message}`, 'bad') }
}
// What your other Motes say they run and this browser lacks (plugin-hints.js). Drawing it asks nobody anything:
// only review reads the repositories, and only the user's own.
const hintsNow = (remotes = R.list) => pluginHints({ remotes, listings: R.listings, status: R.status, installed: PL.host?.list().map(p => p.id) || [], repos: PL.repos })
// address: another of the user's repositories that has it, instead of the first.
async function reviewHint (id, address = null) {
  if (PL.looking) return
  const find = () => hintsNow().find(x => x.id === id)
  let x = find()
  if (x && !x.found) {
    PL.looking = id
    showPlugins({ quiet: true })
    try { await Promise.all(PL.repos.filter(r => !r.list).map(loadRepo)) } finally { PL.looking = null }
    x = find()
    showPlugins({ quiet: true })
  }
  if (pageRoute().view !== 'plugins') return // the user left
  if (!x) { toast(PL.host.get(id) ? HINT_TEXT.here(id) : HINT_TEXT.gone(id)); drawHints(); return }
  const f = x.also.find(o => o.r.address === address) || x.found
  if (f) return installFromRepo(f.r, f.e, true)
  const failed = PL.repos.filter(r => r.error).length
  toast(failed ? `${id}: not found. ${plural(failed, 'repository', 'repositories')} could not be read.` : `${id} is not in your repositories.`, 'bad')
}
function hintsBlock () {
  const hints = hintsNow()
  const none = hints.length ? '' : hintsEmpty(R.list, R.listings)
  PL.hinted = hintsSig(hints) + none
  if (!hints.length && !none) return h('section', { id: 'pmotes', hidden: true })
  const own = !PL.repos.some(x => canonRepo(x.repo.address) === canonRepo(SUGGESTED_REPO))
  return h('section', { class: 'shelf', id: 'pmotes', tabindex: '-1', data: { k: 'pmotes' }, 'aria-label': HINT_TEXT.title }, heading(HINT_TEXT.title, hints.length),
    h('p', { class: 'small' }, none || HINT_TEXT.lead, none && hintsSteps(R.list, R.listings).map(stepLine)),
    hints.length > 0 && own && h('p', {}, HINT_TEXT.own, ' ', h('button', { class: 'link', type: 'button', data: { k: 'ph-own' }, 'aria-label': 'Add Mote’s own repository', onclick: async () => { await addRepo(SUGGESTED_REPO); $('#pmotes')?.focus({ preventScroll: true }) } }, HINT_TEXT.addOwn)),
    hints.length > 0 && h('div', { class: 'list' }, hints.map(x => {
      const row = hintRow(x, { repos: PL.repos.length, looking: PL.looking })
      return h('div', { class: 'row' }, h('div', { class: 'ficon' }, icon('plug')),
        h('div', { class: 'rmain' }, h('span', { class: 'rt' }, row.id), h('div', { class: 'rs' }, h('span', {}, row.says), h('span', {}, row.where)),
          row.also.map(a => h('p', { class: 'small' }, a.label, ' ', h('button', { class: 'link', type: 'button', data: { k: row.key + ':' + a.address }, 'aria-label': `review ${row.id} from ${a.address}`, onclick: () => reviewHint(row.id, a.address) }, 'review that one')))),
        h('div', { class: 'ract' }, row.review && h('button', { class: 'btn sm sec', type: 'button', 'aria-disabled': row.busy ? 'true' : null, data: { k: row.key }, 'aria-label': `${row.review} ${row.id}`, onclick: () => reviewHint(row.id) }, row.review)))
    })))
}
const hintsState = () => { const x = hintsNow(); return hintsSig(x) + (x.length ? '' : hintsEmpty(R.list, R.listings)) }
// A list arrived, changed or left: the rows follow, and only they, since a form on this page may hold something unsaved. An
// open dialog gives the focus back to the button it came from, so they wait until it is closed.
function hintsMoved () {
  if (pageRoute().view === 'plugins' && PL.host && hintsState() !== PL.hinted) drawHints()
}
function drawHints () {
  const box = $('#pmotes')
  if (!box) return
  const dlg = !$('#modal').hidden && $('#modal').firstElementChild
  if (dlg) {
    if (PL.hintsWait !== dlg) { PL.hintsWait = dlg; dlg.addEventListener('closed', () => { PL.hintsWait = null; setTimeout(hintsMoved) }, { once: true }) }
    return
  }
  const fk = box.contains(document.activeElement) && focusKeyOf(document.activeElement)
  const block = hintsBlock()
  box.replaceWith(block)
  if (fk) (byFocusKey(fk) || block).focus({ preventScroll: true })
}
// The repository a library file named for a plugin: offered, never added by itself.
function claimLine (rec) {
  const address = claimedRepo(rec, PL.repos)
  return address && h('p', { class: 'small' }, CLAIM_TEXT.line(address), ' ',
    h('button', { class: 'link', type: 'button', data: { k: 'pcl:' + rec.id }, onclick: () => confirmBox(CLAIM_TEXT.title, [h('p', { class: 'mono' }, address), ...CLAIM_TEXT.body(address, rec.name).map(t => h('p', {}, t))], [{ label: 'add', run: async () => { await addRepo(address); if (pageRoute().view === 'backup') showBackup({ quiet: true }) } }]) }, CLAIM_TEXT.add))
}
function repoInfo (id) {
  for (const r of PL.repos) {
    const e = r.list?.plugins.find(p => p.id === id && p.manifest)
    if (e) return { status: repoStatus(e.manifest, PL.host.get(id)?.rec), version: e.manifest.version, r, e }
  }
  return null
}

// The bridge's plugin store (bridge/API.md, "Plugin packages"): mirror installs and removals, offer
// what is there and not here. Nothing from it is installed without the consent dialog.
const diskTransport = () => engine.mode === 'bridge' && C.state?.plugins?.available ? { list: bridgePlugins.list, put: bridgePlugins.put, del: bridgePlugins.del } : null
let diskSyncing = false
// the periodic reconciliation and every mirror of a user's change take turns, each reading PL.sync and the
// installed plugins when its turn comes: a listing taken before a removal can then not upload it again
const diskQueue = serial()
let diskSig = ''
const diskSeen = { last: 0, key: '', view: '' }
// called on every state poll and route change; diskSyncDue (plugin-disksync.js) decides
function maybeSyncPluginsDisk () {
  const key = diskTransport() ? 'on' : 'off'
  const view = pageRoute().view
  const now = Date.now()
  const due = diskSyncDue({ now, last: diskSeen.last, key, lastKey: diskSeen.key, view, lastView: diskSeen.view })
  diskSeen.view = view
  if (!due || !PL.host || diskSyncing) return
  diskSeen.key = key; diskSeen.last = now
  syncPluginsDisk()
}
async function syncPluginsDisk () {
  if (!PL.host || diskSyncing) return
  const t = diskTransport()
  if (!t) { if (PL.offers.length || PL.gone.length) { PL.offers = []; PL.gone = []; pluginsChanged() } return }
  diskSyncing = true
  try {
    const local = () => PL.host.list().map(p => ({ id: p.id, version: p.rec.version, sha256: p.rec.sha256, zip: p.rec.zip }))
    const r = await diskQueue(async () => {
      const out = await runSync(t, local, PL.sync, compareVersions)
      PL.sync = out.memo
      await saveMeta('sync', PL.sync)
      return out
    })
    PL.offers = r.offer; PL.gone = r.gone
    const sig = JSON.stringify([r.offer, r.gone])
    if (sig !== diskSig && pageRoute().view === 'plugins' && $('#modal').hidden) showPlugins({ quiet: true })
    diskSig = sig
    endLeftOn()
  } catch (err) { console.warn('plugin disk sync', err) } finally { diskSyncing = false }
}
async function installDiskOffer (o) {
  try {
    const r = await fromZip(await bridgePlugins.get(o.id))
    if (!r.ok) return refused(o.id + ' (on the bridge’s disk)', r.errors)
    offerPackage(r.pkg, { kind: 'disk' })
  } catch (err) { toast(err.message, 'bad') }
}
async function keepGone (id) {
  const p = PL.host.get(id)
  if (!p) return
  const r = await diskQueue(async () => {
    const memo = { ...PL.sync, agreed: { ...(PL.sync?.agreed || {}) } }
    delete memo.agreed[id]
    const out = await uploadPackage(diskTransport(), { id, sha256: p.rec.sha256, zip: p.rec.zip }, memo)
    const next = afterKeep(PL.sync, out)
    if (next !== PL.sync) { PL.sync = next; await saveMeta('sync', PL.sync) }
    return out
  })
  // the notice goes only once the bridge has the copy again; otherwise it stays, to try again
  if (!r.ok) { toast(`${p.rec.name}: the bridge did not take the copy. Try again.`, 'bad'); return }
  PL.gone = PL.gone.filter(x => x !== id)
  showPlugins({ quiet: true })
}

// -> whether they are saved. A store that is full keeps the old ones, and the user hears it.
async function savePluginSettings (id, values) {
  try { await PL.host.setSettings(id, values) } catch (err) { toast(`Settings not saved: ${err.message}`, 'bad'); return false }
  toast('Settings saved')
  return true
}
function settingsForm (row) {
  const vals = PL.host.settings(row.id)
  const fields = row.settings.map(s => {
    const id = `ps-${row.id.replace(/\W/g, '-')}-${s.key}`
    if (s.type === 'toggle') return h('label', { class: 'opt' }, h('input', { type: 'checkbox', name: s.key, checked: !!vals[s.key] || null }), s.label, s.hint && h('small', {}, ' ' + s.hint))
    const input = s.type === 'select'
      ? h('select', { id, name: s.key }, s.options.map(o => h('option', { value: o.value, selected: o.value === vals[s.key] || null }, o.label)))
      : h('input', { id, name: s.key, autocomplete: 'off', ...settingInput(s), value: vals[s.key] ?? '' })
    return h('label', { class: 'field', for: id }, h('span', {}, s.label), input, s.hint && h('small', {}, s.hint))
  })
  return h('form', {
    class: 'pform',
    onsubmit: async ev => {
      ev.preventDefault()
      const out = {}
      for (const el of ev.target.querySelectorAll('input, select')) out[el.name] = el.type === 'checkbox' ? el.checked : el.value
      await savePluginSettings(row.id, out)
    }
  }, fields, h('div', { class: 'actions' }, h('button', { class: 'btn sm', type: 'submit' }, 'save')))
}

function pluginRow (p) {
  const ri = repoInfo(p.id)
  const row = rowModel(p, { usage: PL.usage.get(p.id) || null, annotated: lib.annotatedBy(p.id), repo: ri, added: lib.unopenedBy(p.id, onDiskByChoice).length })
  const tid = 'pt-' + p.id.replace(/\W/g, '-')
  return h('section', { class: 'pitem', 'aria-labelledby': tid + '-n' },
    h('div', { class: 'phead' },
      h('div', { class: 'pmain' },
        h('h3', { id: tid + '-n' }, row.name, h('span', { class: 'pver' }, ' ' + row.version)),
        h('p', { class: 'small' }, row.description),
        h('p', { class: 'rs' }, h('span', {}, 'by ' + row.author), h('span', {}, row.source), h('span', {}, 'stores ' + sizeWords(row.storage)), h('span', { class: row.problem ? 'pstate bad' : 'pstate' }, row.state))),
      h('label', { class: 'opt ptoggle', for: tid },
        h('input', { id: tid, type: 'checkbox', checked: row.enabled || null, data: { k: 'pon:' + p.id }, onchange: ev => switchPlugin(p, ev.target) }), 'on')),
    row.retype && h('p', { class: 'notice' }, `${row.name} ${row.retype}.`),
    claimLine(p.rec),
    row.enabled && row.networks.length > 0 && NS.bridge === 'old' && h('p', { class: 'notice' }, `Its network ${NETS_OLD}. `, h('a', { class: 'link', href: href.bridge(), data: { k: 'pnet-up:' + p.id }, onclick: pressUpdate }, NL_TEXT.update)),
    row.problem && h('p', { class: 'notice' }, row.problem, ' ', row.canRestart && h('button', { class: 'link', type: 'button', onclick: () => PL.host.restart(p.id) }, 'restart'),
      p.state === 'changed' && h('button', { class: 'link', type: 'button', onclick: () => location.reload() }, 'reload')),
    (p.errors || []).length > 1 && h('ul', { class: 'perrs' }, p.errors.map(e => h('li', {}, e))),
    h('details', {}, h('summary', {}, 'access'),
      row.access.length ? h('ul', { class: 'paccess' }, row.access.map(a => h('li', {}, a))) : h('p', { class: 'small' }, 'No access.'),
      row.hosts.length > 0 && h('p', { class: 'small' }, 'Sites: ', h('span', { class: 'mono' }, row.hosts.join(', '))),
      row.networks.length > 0 && h('p', { class: 'small' }, 'Networks: ', row.networks.join(' · '))),
    searchesMade(p.id),
    row.settings.length > 0 && h('details', {}, h('summary', {}, 'settings'), settingsForm(row)),
    h('div', { class: 'actions' },
      row.update && ri && h('button', { class: 'btn sm', type: 'button', onclick: () => installFromRepo(ri.r, ri.e) }, 'update to ' + row.update),
      h('button', { class: 'btn sm sec', type: 'button', data: { k: 'prm:' + p.id }, onclick: () => removePlugin(row) }, [icon('trash'), 'remove'])))
}

function repoBlock (r) {
  const items = r.list?.plugins || []
  return h('section', { class: 'dsec', 'aria-label': 'repository ' + r.address },
    h('div', { class: 'sec-h' }, h('h3', {}, r.list?.name || r.address), h('span', { class: 'n mono' }, r.address),
      h('span', { class: 'acts' },
        h('button', { class: 'link', type: 'button', disabled: r.loading || null, onclick: () => loadRepo(r) }, r.loading ? 'loading…' : 'refresh'), ' ',
        h('button', { class: 'link', type: 'button', onclick: () => removeRepo(r) }, 'remove'))),
    borrowed(r.address) && h('p', { class: 'notice' }, BORROWED),
    r.error && h('p', { class: 'notice' }, 'Could not read this repository: ' + r.error),
    !r.list && !r.error && !r.loading && h('p', { class: 'quietline' }, h('button', { class: 'link', type: 'button', onclick: () => loadRepo(r) }, 'list its plugins')),
    items.length > 0 && h('div', { class: 'list' }, items.map(e => {
      const st = e.manifest ? repoStatus(e.manifest, PL.host.get(e.id)?.rec) : null
      return h('div', { class: 'row' },
        h('div', { class: 'ficon' }, icon('plug')),
        h('div', { class: 'rmain' },
          h('span', { class: 'rt' }, e.manifest?.name || e.id, e.manifest && h('span', { class: 'pver' }, ' ' + e.manifest.version)),
          h('div', { class: 'rs' }, e.manifest ? h('span', {}, e.manifest.description) : h('span', { class: 'bad' }, e.errors.join(' · ')))),
        h('div', { class: 'ract' },
          st === 'install' && h('button', { class: 'btn sm', type: 'button', data: { k: 'pin:' + e.id }, onclick: () => installFromRepo(r, e) }, 'install'),
          st === 'update' && h('button', { class: 'btn sm', type: 'button', onclick: () => installFromRepo(r, e) }, 'update'),
          (st === 'installed' || st === 'older') && h('span', { class: 'small' }, st === 'installed' ? 'installed' : 'older than installed')))
    })))
}

/* ---- settings, bridge and network: what is running, what it may do and how it connects ---- */
// info: the latest GET /bridge (null before the first, or from a bridge before 0.5); errors: field -> words.
// updated: { to } once this page saw an update restart the bridge; gone: the process id of the bridge that quit from this page.
// focus: a field to focus once the page is drawn (fieldLink); asked: the plugins tab has read the bridge once.
const BR = { info: null, missing: false, errors: {}, busy: null, restarting: false, latest: null, timer: null, updated: null, gone: null, focus: null, asked: false }

async function loadBridgeInfo () {
  if (engine.mode !== 'bridge') { BR.info = null; return null }
  try {
    const info = await engine.bridgeInfo()
    if (stillQuit(BR.gone, info)) return BR.info
    BR.info = info; BR.missing = false; BR.gone = null
    healthInfo(info); doorNews(info)
  } catch (e) { BR.missing = e.status === 404; if (!BR.missing) throw e }
  const u = BR.info?.update
  if (u?.found && (u.phase === 'ready' || u.phase === 'restarting')) BR.updated = { to: u.found }
  return BR.info
}

// The two tabs about the bridge: the program (bridge) and how it connects (network). Both hold fields that
// wait for a restart, and both follow the bridge while they are shown.
const BRIDGE_VIEWS = new Set(['bridge', 'network'])
function showBridge ({ quiet = false } = {}) {
  const r = pageRoute()
  if (!BRIDGE_VIEWS.has(r.view)) {
    clearInterval(BR.timer); BR.timer = null
    if (r.view === 'mote' && UC.read) showMote({ quiet: true }) // a restart asked from a row
    if (r.view === 'plugins') drawThrough() // the one bridge setting that stands with the plugins
    return
  }
  if (!quiet) { S.cur = null; V.hash = null; S.from = S.fromKey = null; closeTheater(false); gc() }
  renderTabs(r); renderSubnav(null)
  if (document.activeElement !== qInput) qInput.value = ''
  document.title = r.view + ' · Mote'
  const head = h('h1', { class: 'display' }, r.view)
  if (engine.mode !== 'bridge') {
    view.replaceChildren(head, noBridge('No bridge is connected.'), ...[doorBox()].filter(Boolean), ...(HOST && r.view === 'bridge' ? [h('section', { class: 'shelf' }, hostUpdateRow())] : []))
    return
  }
  // figures change every few seconds: refresh them while the page is shown, never the form under a cursor
  BR.timer ||= setInterval(() => {
    if (!BRIDGE_VIEWS.has(pageRoute().view)) { clearInterval(BR.timer); BR.timer = null; return }
    if (BR.restarting || BR.busy || view.contains(document.activeElement) && document.activeElement.matches('input:not([type=checkbox]), select')) return
    loadBridgeInfo().then(() => refreshCache()).then(() => showBridge({ quiet: true })).catch(() => {})
  }, 3000)
  if (!BR.info && !BR.missing) {
    view.replaceChildren(head, h('p', { class: 'quietline' }, 'reading the bridge…'))
    loadBridgeInfo().then(() => refreshCache()).then(() => showBridge({ quiet: true }), e => { toast(bridgeError(e.status, e.message), 'bad'); bridgeSilent(r.view, h('h1', { class: 'display' }, r.view)) })
    return
  }
  const fk = focusKeyOf(document.activeElement)
  const y = scrollY
  view.replaceChildren(head, ...bridgeAway() || (r.view === 'network' ? networkPage() : bridgePage()).filter(Boolean))
  if (fk) byFocusKey(fk)?.focus({ preventScroll: true })
  scrollTo(0, y)
  if (BR.focus) { const el = document.getElementById(BR.focus); BR.focus = null; if (el) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'center' }) } }
}
// A link to one bridge setting: it opens the tab that draws the field and puts the keyboard on it.
const fieldLink = (key, text, { k, before } = {}) => h('a', { class: 'link', href: href[fieldTab(key)](), data: { k }, onclick: () => { BR.focus = 'bset-' + key; before?.() } }, text)

const extLink = (href, text) => h('a', { class: 'link', href, target: '_blank', rel: 'noopener' }, text)

// Why a bridge tab has nothing to show: a bridge too old to say, or one that quit from here. null: it has.
function bridgeAway () {
  if (BR.missing) {
    return [h('p', { class: 'notice' }, 'This bridge is older than 0.5 and cannot report itself or take settings from the page. ',
      extLink(SOURCE.releases, 'get the latest bridge'))]
  }
  return BR.gone ? [h('p', { class: 'notice', role: 'status' }, quitPlan(BR.info).gone)] : null
}

// What stands above the fields on both tabs: settings waiting for a restart, or why there are none to change.
function bridgeBar (info) {
  if (info.settings) return pendingBar(info, restartPlan(info, { remote: overLan(location) }))
  return h('div', { class: 'notice bpending', role: 'status' }, h('p', {}, BR.restarting ? 'The bridge is restarting…' : noSettings(info)),
    h('button', { class: 'btn sm', type: 'button', data: { k: 'br-restart-held' }, disabled: BR.restarting || null, onclick: () => askRestart() }, 'restart this bridge'))
}

// The fields of one group, for a section that has a heading of its own; null when this bridge has none of them.
function bridgeFields (model, id) {
  const g = model?.find(x => x.id === id)
  return g ? h('div', { class: 'bset bone', role: 'group', 'aria-label': g.label }, g.fields.map(f => bridgeField(f))) : null
}

function bridgePage () {
  const info = BR.info
  const s = bridgeSummary(info)
  const meter = cacheMeter(C.state, info)
  const model = settingsModel(info)
  const own = info.install && !HOST && !ownedByApp(info) // a program of its own, not the app's
  const place = (label, path) => !!path && h('div', { class: 'bplace' }, h('dt', {}, label), h('dd', { class: 'mono' }, path))
  return [
    h('p', { class: 'bline' },
      h('span', {}, h('span', { class: 'dot live' }), ' ', BR.restarting ? 'restarting…' : `running ${s.uptime}`),
      h('span', { class: 'bsep' }), h('span', {}, 'version ' + s.version),
      h('span', { class: 'bsep' }), h('span', {}, s.system),
      h('span', { class: 'bsep' }), h('span', {}, s.address)),
    h('p', { class: 'small' }, 'Sharing this bridge’s list, and other bridges: ', h('a', { class: 'link', href: href.devices(), data: { k: 'br-bridges' } }, 'devices'),
      ' · ', docsLink('help', 'bridge', 'the-bridges-page')),
    bridgeBar(info),
    h('dl', { class: 'bfig' }, s.figures.map(f => h('div', {}, h('dt', {}, f.label), h('dd', {}, f.value)))),
    h('section', { class: 'shelf bnow', id: 'bnow', 'aria-label': 'fetching now' }, ...nowPanel()),
    h('section', { class: 'shelf' }, h('h2', { class: 'bh' }, 'on disk'),
      h('p', { class: 'small' }, meter.text),
      meter.fraction != null && h('div', { class: 'meter bmeter' + (meter.warn ? ' warn' : '') }, h('i', { style: { width: (meter.fraction * 100).toFixed(1) + '%' } })),
      bridgeFields(model, 'storage'),
      h('dl', { class: 'pfacts' }, place('cache', info.dirs?.cache), place('kept files', info.dirs?.keep), place('library and settings', info.dirs?.data))),
    h('section', { class: 'shelf' }, h('h2', { class: 'bh' }, 'this program'),
      installLine(info) && h('p', { class: 'small binstall' }, installLine(info)),
      h('p', { class: 'small' }, `process ${info.pid} · started ${new Date(info.started * 1000).toLocaleString()} · ${plural(info.torrents?.loaded || 0, 'torrent')} loaded`,
        info.renderers ? ` · ${plural(info.renderers, 'device')} found` : '', info.tickets ? ` · ${plural(info.tickets, 'stream link')} open` : ''),
      bridgeFields(model, 'startup'),
      h('div', { class: 'actions' },
        h('button', { class: 'btn sec', type: 'button', data: { k: 'br-restart' }, disabled: BR.restarting || null, onclick: () => askRestart() }, 'restart the bridge'),
        own && h('button', { class: 'btn sec', type: 'button', data: { k: 'br-quit' }, disabled: BR.restarting || null, onclick: () => askQuit() }, 'quit the bridge'),
        own && h('button', { class: 'btn sec', type: 'button', data: { k: 'br-pair' }, disabled: BR.restarting || null, onclick: () => askNewPairing() }, 'new pairing')),
      bridgeUpdateRow(info, BR.latest))
  ]
}

function networkPage () {
  const info = BR.info
  const { lanLink } = bridgeSummary(info)
  const lan = lanLink && h('p', { class: 'small' }, 'Phones on this network open ', h('span', { class: 'mono' }, lanLink), ' and then pair with the bridge’s link.')
  const groups = (settingsModel(info) || []).filter(g => g.tab === 'network')
  const door = doorField(info)
  const draw = g => h('fieldset', { class: 'bgroup' },
    h('legend', {}, g.label),
    g.id === 'devices' && h('p', { class: 'small' }, 'Who is connected is under ', h('a', { class: 'link', href: href.devices(), data: { k: 'bn-devices' } }, 'devices'), '.'),
    g.fields.map(f => bridgeField(f, f.key === 'lan' ? lan : null)),
    g.id === 'devices' && door)
  const [left, right] = [['speed', 'devices'], ['peers', 'inout']].map(ids => groups.filter(g => ids.includes(g.id)).map(draw))
  const traffic = gateGroup()
  return [
    h('p', { class: 'small' }, 'How the bridge connects. Saved by the bridge, for every browser paired with it. ', docsLink('what each setting does', 'bridge', 'settings')),
    bridgeBar(info),
    (groups.length > 0 || traffic) && h('form', { class: 'bset bcols', onsubmit: ev => ev.preventDefault() }, [left, [traffic, ...right]].map(col => h('div', { class: 'bcol' }, col))),
    !groups.some(g => g.id === 'devices') && door,
    !groups.some(g => g.fields.some(f => f.key === 'lan')) && lan // no settings to stand under, still open to the network
  ]
}

/* ---- this mote: what it is for (uses.js decides and words everything) ---- */
// The tab, the first run and the line on home. Nothing here is a remote's to press (pad-tv.js REFUSED_VIEWS, data-pad="no"),
// and nothing is sent but by a press.
// lost: the last read failed; paired: this page made this browser's first pairing; facts: what the first run is decided by, null while it is read; pick: its ticks.
const UC = { timer: null, open: new Set(), busy: false, read: false, sig: '', silent: false, paired: false, facts: null, reading: false, pick: USE_FIRST, lost: false }
const usesAsked = () => readWishes(lib.freshPref(USES_PREF)) // another tab may have changed it
function useFacts () {
  if (padOk()) padLoad()
  return {
    info: BR.info, share: R.share, nearby: N.data, remotes: R.list, states: R.status, listings: R.listings,
    pads: PAD.rec?.pads || [], live: new Set((PAD.host?.sessions() || []).map(s => s.id)), wishes: usesAsked().on, now: Math.floor(Date.now() / 1000), lost: UC.lost, proxy: !!gateRow('proxy'), gate: gateHere()
  }
}
// Throws when one of the answers did not come: the loaders themselves keep what they had, without a word.
const USE_READ = sharedRead(() => readUsesNow().then(() => { UC.lost = false }, e => { UC.lost = true; throw e }))
const readUses = USE_READ.share
async function readUsesNow () {
  await loadBridgeInfo()
  const [share, near, remotes] = [R.share, N.data, R.list]
  await Promise.all([loadShare(), nearbyOn() && loadNearby(), loadRemotes()])
  if (R.share === share || R.share?.unread || (nearbyOn() && N.data === near) || R.list === remotes) throw new Error('The bridge did not answer.')
  for (const x of R.list) if (!R.last.has(x.id)) askListing(x.id)
  UC.read = true
}
function showMote ({ quiet = false } = {}) {
  const r = pageRoute()
  if (r.view !== 'mote') return
  if (!quiet) { leaveForPage(r); UC.sig = ''; UC.read = UC.silent = false }
  document.title = 'this mote · Mote'
  const head = h('h1', { class: 'display' }, 'this mote')
  if (engine.mode !== 'bridge') { UC.sig = ''; return view.replaceChildren(head, noBridge('No bridge is connected.'), ...[doorBox()].filter(Boolean)) }
  if (!usesAsked().asked && !lib.pref(LINE_PREF)) lib.setPref(LINE_PREF, 1) // whoever is here needs no line that leads here
  UC.timer ||= setInterval(() => {
    if (pageRoute().view !== 'mote') { clearInterval(UC.timer); UC.timer = null; return }
    if (!document.hidden && !UC.busy && !BR.restarting) refreshMote()
  }, 3000)
  if (!UC.read) {
    view.replaceChildren(head, h('p', { class: 'quietline' }, 'reading the bridge…'))
    return refreshMote()
  }
  const { asked } = usesAsked(); const facts = useFacts()
  const m = tabModel(asked, facts); const devs = devices(facts)
  // words that change (a time, an amount) are changed in place: never a new button under a press, nor the opener of a dialog
  const sig = JSON.stringify([m.ready, m.fewer, m.rows.map(x => ({ ...x, state: 0, label: 0, words: 0 })), devs.map(d => [d.k, d.name]), asked, UC.busy, [...UC.open], BR.missing, BR.gone, BR.restarting, BR.info?.pending])
  if (quiet && sig === UC.sig) {
    const swap = (was, now) => { if (was && was.outerHTML !== now.outerHTML) was.replaceWith(now) }
    for (const x of m.rows) swap(view.querySelector(`[data-use="${x.key}"] .ustate`), useState(x))
    for (const d of devs) swap(byFocusKey('k:ud:' + d.k)?.previousElementSibling, deviceWords(d))
    drawNets()
    return
  }
  if (quiet && !$('#modal').hidden) return drawNets() // drawn once the dialog is closed, so that the keyboard goes back to what opened it
  UC.sig = sig
  const fk = focusKeyOf(document.activeElement); const y = scrollY
  view.replaceChildren(head, ...(bridgeAway() || [bridgeBar(BR.info), h('div', { class: 'ucols', data: { pad: 'no' } },
    h('section', { 'aria-labelledby': 'uses-h' },
      h('h2', { class: 'bh', id: 'uses-h' }, UTEXT.tab),
      h('div', { class: 'uses', onkeydown: useKeys }, m.rows.map(x => useRow(x, m.ready && !UC.busy, asked))),
      m.fewer && h('p', { class: 'small' }, UTEXT.fewer),
      h('p', { class: 'small' }, UTEXT.under[0], h('a', { class: 'link', href: href.network(), data: { k: 'us-net' } }, UTEXT.under[1]), UTEXT.under[2]),
      netSection()),
    h('section', { class: 'upanel', 'aria-labelledby': 'udevs-h' },
      h('h2', { class: 'bh', id: 'udevs-h' }, UTEXT.devices),
      devs.length ? h('ul', { class: 'udevs' }, devs.map(d => h('li', {},
        deviceWords(d),
        h('button', { class: 'link danger', type: 'button', disabled: UC.busy || UC.lost || null, data: { k: 'ud:' + d.k }, 'aria-label': `Remove ${d.name}`, onclick: () => askRemoval(d) }, 'remove'))))
        : h('p', { class: 'small' }, UTEXT.none),
      h('button', { class: 'btn', type: 'button', data: { k: 'us-connect' }, onclick: askConnect }, UTEXT.connect),
      h('p', { class: 'small' }, UTEXT.connectNote, ' ', docsLink(CTEXT.help, 'connect', undefined, 'us-help'))))]).filter(Boolean))
  if (fk) byFocusKey(fk)?.focus({ preventScroll: true })
  if (quiet) scrollTo(0, y)
}
function refreshMote () {
  return readUses().then(() => showMote({ quiet: true }), () => {
    if (UC.read) return showMote({ quiet: true }) // it says that the bridge does not answer; asked again in a moment
    if (UC.silent) return
    UC.silent = true
    bridgeSilent('mote', h('h1', { class: 'display' }, 'this mote'))
  })
}
const useState = x => h('p', { class: 'ustate ' + x.state, id: `use-${x.key}-s` }, h('span', { class: 'dot ' + ({ works: 'live', off: 'none' }[x.state] ?? 'warn'), 'aria-hidden': 'true' }), h('b', {}, x.label), ' ', x.words)
const deviceWords = d => h('div', {}, h('b', {}, h('span', { class: 'dot ' + d.dot, 'aria-hidden': 'true' }), d.name), h('span', {}, d.text))
// How many devices stand in a row before “more”.
const USE_DEVICES = 5
// The bridge's answer turns a tick, not the press.
function useRun (a, asked, ev) {
  if (a.act) return gateAct(a.act, ev)
  if (secondClick(ev) || UC.busy) return
  // what was ticked stays ticked, also where nobody was ever asked and the last device goes
  const run = () => doUses(a.requests, a.wishes === false ? undefined : tickedOf(asked, useFacts()))
  if (a.ask) askLines(a.ask, run); else run()
}
function useMine (pid) {
  const p = N.data?.pairs.find(p => p.pid === pid)
  if (p) busyUses(() => sawPair(p))
}
function useTicks (x, ready, asked) {
  if (!x.ticks) return null
  const open = UC.open.has(x.key); const shown = open ? x.ticks : x.ticks.slice(0, USE_DEVICES)
  const tick = (t, name) => h('label', { class: 'opt' },
    h('input', { type: 'checkbox', checked: t.on || null, disabled: !ready || null, data: { k: `uk:${x.key}:${t.id}`, pad: 'no' }, 'aria-label': name, 'aria-describedby': x.opens ? `use-${x.key}-o` : null, onclick: ev => { ev.preventDefault(); useRun(t, asked, ev) } }), t.label)
  return h('div', { class: 'uticks', role: 'group', 'aria-label': x.caption || x.name, data: { pad: 'no' } },
    x.caption && h('span', { class: 'ucap' }, x.caption + ':'),
    shown.map(t => tick(t, `${x.caption || x.name}: ${t.label}`)),
    shown.length < x.ticks.length && h('button', { class: 'link', type: 'button', data: { k: 'uk-more:' + x.key }, onclick: () => { UC.open.add(x.key); showMote({ quiet: true }); byFocusKey(`k:uk:${x.key}:${x.ticks[USE_DEVICES].id}`)?.focus() } }, `${x.ticks.length - shown.length} more`),
    x.each && h('div', { class: 'ueach' }, tick(x.each, x.each.label)))
}
function useRow (x, ready, asked) {
  const id = 'use-' + x.key
  const press = (a, k) => a && h('button', { class: 'btn sm sec', type: 'button', disabled: !ready || null, data: { k, pad: 'no' }, onclick: ev => useRun({ wishes: false, ...a }, asked, ev) }, a.label)
  return h('div', { class: 'use' + (x.ticked || x.fixed ? '' : ' off'), data: { use: x.key } },
    x.fixed ? h('span', {}) : h('input', { type: 'checkbox', id, checked: x.ticked || null, disabled: !ready || x.locked || null, 'aria-describedby': (x.opens ? id + '-o ' : '') + id + '-s', data: { k: id }, onclick: ev => { ev.preventDefault(); x.key === 'address' ? askAddress(!x.ticked, ev) : askUse(x.key, !x.ticked, asked) } }),
    h('div', {},
      h(x.fixed ? 'b' : 'label', x.fixed ? {} : { for: id }, x.name),
      !x.fixed && h('p', {}, x.does),
      x.opens && h('p', { class: 'opens', id: id + '-o' }, x.opens),
      useState(x),
      x.steps?.map(stepLine),
      useTicks(x, ready, asked),
      (x.action || x.also || x.mine || x.guide || x.traffic) && h('p', { class: 'uact' },
        press(x.action, 'ua:' + x.key),
        press(x.also, 'ub:' + x.key),
        x.mine?.map(p => h('button', { class: 'btn sm sec', type: 'button', disabled: !ready || null, data: { k: `um:${x.key}:${p.pid}`, pad: 'no' }, onclick: () => useMine(p.pid) }, `${p.name} ${UTEXT.mine}`)),
        x.traffic && h('button', { class: 'link', type: 'button', data: { k: 'ut:' + x.key }, onclick: ev => gateAct('more', ev) }, 'torrent traffic'),
        x.guide && h('button', { class: 'link', type: 'button', data: { k: 'ug:' + x.key }, onclick: showAwayGuide }, 'what to do'))))
}
// What is there and what to do for "away from home", as it stands when it is opened.
function showAwayGuide () {
  const g = awayGuide(useFacts())
  confirmBox(g.title, [h('div', { class: 'uguide', data: { pad: 'no' } },
    h('p', {}, g.lead),
    h('ul', { class: 'uhave' }, g.have.map(x => h('li', {}, h('span', { class: 'dot ' + (x.ok ? 'live' : x.ok === false ? 'warn' : 'none'), 'aria-hidden': 'true' }), h('span', {}, h('b', {}, x.where), ' ', x.text)))),
    g.parts.map(p => h('section', { 'aria-labelledby': 'ug-' + p.key },
      h('h4', { id: 'ug-' + p.key }, p.title),
      p.lines.map(t => h('p', {}, t)),
      h(p.key === 'vpn' ? 'ul' : 'ol', {}, p.steps.map(t => h('li', {}, asStep(t)))),
      p.links.length > 0 && h('p', { class: 'ulinks' }, p.links.map(l => h('a', { class: 'link', href: l.href, target: '_blank', rel: 'noopener' }, l.text))))),
    h('p', { class: 'ulinks' }, docsLink('more about VPNs and Tailscale', 'troubleshooting', 'vpns-kill-switches-and-tailscale', 'ug-docs')))], [])
}
// Up and down go from tick to tick, as in a list; Tab still reaches everything.
function useKeys (ev) {
  const d = { ArrowDown: 1, ArrowUp: -1 }[ev.key]
  if (!d || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return
  const all = [...ev.currentTarget.querySelectorAll('input:not(:disabled)')]
  const at = all.indexOf(ev.target)
  if (at < 0) return
  ev.preventDefault(); ev.stopPropagation()
  all[at + d]?.focus()
}
const askLines = (ask, run, danger = false) => confirmBox(ask.title, ask.lines.map(t => h('p', {}, t)), [{ label: ask.yes, danger, padNo: true, run }])
function askUse (key, on, asked) {
  const p = !UC.busy && press(key, on, asked, useFacts())
  if (!p) return
  if (p.ask) return askLines(p.ask, () => doUses(p.requests, p.wishes))
  doUses(p.requests, p.wishes).then(done => { if (done && p.keeps.length) toast(p.keeps.join(' ')) })
}
// The VPN's and the proxy's own sheets do the rest: the tick follows what the bridge then says.
function askAddress (on, ev) {
  const g = gateHere(); if (!g) return
  if (!on) return gateAct('off', ev)
  if (g.why === 'choose') return gateAct('choose', ev)
  if (!g.can.vpn) return gateAct('proxy', ev)
  if (!secondClick(ev)) openHow('row')
}
function askRemoval (d) {
  askLines({ ...removal(d), yes: 'remove' }, () => busyUses(async () => {
    if (d.pad) {
      if (!await padUpdate(r => dropPad(r, d.pad))) return
      PAD.host?.sessions().find(s => s.id === d.pad)?.send({ t: 'no', why: 'gone' })
      PAD.host?.kick(d.pad); padHostSync()
      return
    }
    // access first; a bridge from 0.11 on ends both directions with that one press
    if (d.pid) await N.reads.after(engine.nearby.unpair(d.pid, !!d.rid))
    if (d.rid) { await engine.remotes.remove(d.rid); R.listings.delete(d.rid); R.status.delete(d.rid); R.last.delete(d.rid) }
    await refreshCache()
  }), true)
}
const USE_IO = {
  settings: async body => {
    BR.info = await engine.saveBridgeSettings(body)
    if ('meet' in body) meetSaved(BR.info)
    if ('fromMotes' in body) healthInfo(BR.info)
  },
  share: async body => { R.share = await R.shares.after(engine.share.set(body)) },
  stream: async (pid, on) => { N.data = checkNearby(await N.reads.after(engine.nearby.stream(pid, on))) },
  may: async (pid, change) => { N.data = checkNearby(await N.reads.after(engine.nearby.may(pid, change))); W.reads.changed(); loadWants() }
}
// One change at a time, then everything is read again: also after a failure, so the rows show what is.
async function busyUses (change) {
  if (UC.busy) return false
  const fk = focusKeyOf(document.activeElement) // a disabled control lets go of the keyboard
  UC.busy = true; showMote({ quiet: true })
  let done = false
  try { await change(); done = true } catch (e) { toast(e.message || 'not saved', 'bad') }
  await USE_READ.fresh().catch(() => {}) // one that began before the change holds the old state
  UC.busy = false; showMote({ quiet: true })
  if (fk && pageRoute().view === 'mote' && [document.body, view, null].includes(document.activeElement)) byFocusKey(fk)?.focus({ preventScroll: true })
  return done
}
// wishes: the ticks afterwards, saved only once the bridge did its part
const doUses = (requests, wishes) => busyUses(async () => {
  await sendUses(requests, USE_IO)
  if (wishes) lib.setPref(USES_PREF, writeWishes(wishes))
})

// Home: the first run in its place, or one line above it, or neither (uses.js greet).
function greetHome (draw) {
  const is = greet({
    bridge: engine.mode === 'bridge' && nearbyKnown(), asked: usesAsked().asked, seen: !!lib.pref(LINE_PREF) || !!lib.status().readOnly, lan: overLan(location), app: !!HOST,
    paired: UC.paired, empty: nothingHere(), kept: C.state?.library?.items > 0 || C.state?.library?.tombstones > 0, facts: UC.facts
  })
  if (is === 'wait') readFirst()
  if (is === 'screen') return firstRun()
  const kids = draw()
  return is === 'line' ? [homeLine(), ...kids] : kids
}
async function readFirst () {
  if (UC.reading) return
  UC.reading = true
  if (padOk()) padLoad()
  const read = await readAll({ info: engine.bridgeInfo, share: engine.share.get, nearby: async () => checkNearby(await engine.nearby.get()), remotes: engine.remotes.list })
  UC.facts = { ...read, pads: PAD.rec?.pads || [] }
  UC.reading = false
  if (pageRoute().view === 'home') refreshSection()
}
const homeLine = () => h('p', { class: 'notice bridgebar wide', data: { pad: 'no' } }, UTEXT.line, ' ',
  h('a', { class: 'link', href: href.mote(), data: { k: 'ul-go' }, onclick: () => lib.setPref(LINE_PREF, 1) }, UTEXT.lineLink), ' · ',
  h('button', { class: 'link', type: 'button', data: { k: 'ul-no' }, onclick: () => { lib.setPref(LINE_PREF, 1); refreshSection(true); view.focus({ preventScroll: true }) } }, UTEXT.notNow))
function firstRun () {
  const off = UC.busy || null
  return [h('div', { class: 'ufirst', data: { pad: 'no' } },
    h('h1', { class: 'display' }, UTEXT.title), h('p', { class: 'ulead' }, UTEXT.lead),
    h('div', { class: 'uses', onkeydown: useKeys }, firstRows(UC.facts).map(x => {
      const id = 'first-' + x.key; const on = UC.pick.includes(x.key)
      return h('div', { class: 'use' + (on ? '' : ' off'), data: { use: x.key } },
        h('input', { type: 'checkbox', id, checked: on || null, disabled: off, 'aria-describedby': id + '-d', data: { k: id }, onchange: ev => { UC.pick = pickUse(UC.pick, x.key, ev.target.checked); drawPicks() } }),
        h('div', {}, h('label', { for: id }, x.name), h('div', { id: id + '-d' }, h('p', {}, x.does), h('p', { class: 'opens' }, x.opens))),
        h('span', { class: 'utag' }, x.tag))
    })),
    howBlock(off),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', type: 'button', disabled: off, data: { k: 'uf-start' }, onclick: () => startUses(false) }, UTEXT.start),
      h('button', { class: 'btn sec', type: 'button', disabled: off, data: { k: 'uf-connect' }, onclick: () => startUses(true) }, UTEXT.startConnect),
      h('button', { class: 'link', type: 'button', disabled: off, data: { k: 'uf-no' }, onclick: () => { lib.setPref(USES_PREF, writeWishes([])); leaveFirst(); settleChoice() } }, UTEXT.notNow),
      h('span', { class: 'small' }, UTEXT.later)))]
}
function drawPicks () {
  for (const el of view.querySelectorAll('.ufirst .use')) { const on = UC.pick.includes(el.dataset.use); el.querySelector('input').checked = on; el.classList.toggle('off', !on) }
}
async function startUses (connect) {
  if (UC.busy) return
  const p = startPlan(UC.pick, { ...UC.facts, now: 0 })
  UC.busy = true; refreshSection(true)
  try {
    await sendUses(p.requests, USE_IO)
    lib.setPref(USES_PREF, writeWishes(p.wishes))
  } catch (e) { UC.busy = false; toast(e.message || 'not saved', 'bad'); return refreshSection(true) }
  UC.busy = false
  const how = PT.pick; PT.pick = null
  leaveFirst()
  settleChoice()
  const asks = how && makeChoice(how) // true: a dialog is up, and the next one waits for it
  if (!connect) return
  if (asks) $('#modal .dlg').addEventListener('closed', () => setTimeout(askConnect), { once: true }); else askConnect()
}
function leaveFirst () { refreshSection(true); scrollTo(0, 0); view.focus({ preventScroll: true }) }

/* The bridge setting about plugins, drawn in the plugins tab and only while a bridge offers it. In a box of its own:
   the bridge answers later than the page is drawn, and a redraw of it all would lose what is typed above. */
function drawThrough () {
  const box = $('#pthrough')
  if (!box) return
  const f = engine.mode === 'bridge' && !BR.gone && bridgeFields(settingsModel(BR.info), 'plugins')
  const fk = box.contains(document.activeElement) ? focusKeyOf(document.activeElement) : null
  box.hidden = !f
  box.replaceChildren(...(f ? [h('h2', { class: 'bh' }, 'through the bridge'), f] : []))
  if (fk) byFocusKey(fk)?.focus({ preventScroll: true })
}

// Inside the Android app: page and bridge come with it, so the app is asked, never GitHub from here (host.js words it).
const APP = { channel: channelFor(window, 'update'), state: updateState(null) }
const appHeard = v => { APP.state = updateState(v); showBridge({ quiet: true }) }
if (APP.channel) watchUpdate(APP.channel, appHeard)
const askApp = (call, args) => APP.channel.ask(call, args).then(appHeard, e => appHeard({ ...APP.state, phase: 'failed', error: e.message }))
// Installing ends Mote: what is not written yet goes to disk first, and what plays here is said, also a film that only loads or converts.
async function pressApp (call) {
  if (call !== 'update.install') return askApp(call)
  await lib.flush().catch(() => {})
  return askApp(call, { busy: goingOn().playing })
}
function hostUpdateRow () {
  const r = appUpdateRow(HOST, APP.state)
  return [
    updatesHead(),
    h('p', { class: 'small' }, r.line, r.link && [' ', extLink(r.link.href, r.link.text)]),
    APP.channel && r.button && h('div', { class: 'actions' },
      h('button', { class: 'btn sec', type: 'button', data: { k: 'br-update' }, disabled: r.busy || null, onclick: () => pressApp(r.button.call) }, r.button.label),
      h('span', { class: 'small', role: 'status' }, r.text)),
    APP.channel && r.auto && h('div', { class: 'bfield', data: { pad: 'no' } },
      h('label', { class: 'opt', for: 'br-auto' },
        h('input', { id: 'br-auto', type: 'checkbox', checked: r.auto.on || null, data: { k: 'br-auto' }, 'aria-describedby': 'br-auto-n', onchange: ev => askApp('update.auto', { on: ev.target.checked }) }), AUTO_LABEL),
      h('small', { id: 'br-auto-n' }, r.auto.note)),
    APP.channel && r.last && h('p', { class: 'small' }, r.last)
  ]
}

// where a press of "update the bridge" lands; data-k: the focus stays on it when the page is drawn anew
const updatesHead = () => h('h3', { class: 'bh3', id: 'br-updates', tabindex: '-1', data: { k: 'br-updates' } }, 'updates')

// Updating: the bridge updates itself (signed releases only) when it is installed; otherwise, and for
// bridges before 0.6, the page only asks GitHub whether a newer one is out and links the release page.
function bridgeUpdateRow (info, latest) {
  if (HOST) return hostUpdateRow()
  if (ownedByApp(info)) return [updatesHead(), h('p', { class: 'small' }, updateModel(info).text)]
  const um = updateModel(info, { mem: BR.updated, latest: latest?.tag ? latest : null })
  const check = [
    h('button', { class: 'btn sec', type: 'button', data: { k: 'br-check' }, disabled: latest?.checking || null, onclick: () => checkBridgeUpdate() }, latest?.checking ? 'checking…' : 'check for a newer bridge'),
    latest && !latest.checking && h('span', { class: 'small', role: 'status' }, latest.error ? 'Could not reach GitHub.' : latest.newer ? ['Bridge ', latest.tag.replace('bridge-v', ''), ' is out. ', extLink(SOURCE.releases, 'release page')] : 'This is the latest bridge.')
  ]
  if (!um?.action) {
    return [
      updatesHead(),
      um?.text && h('p', { class: 'small' }, um.text),
      h('div', { class: 'actions' }, ...check),
      h('p', { class: 'small' }, 'The check asks GitHub, only when you press it.')
    ]
  }
  return [
    updatesHead(),
    h('div', { class: 'actions' },
      h('button', { class: 'btn sec', type: 'button', data: { k: 'br-update' }, disabled: um.busy || BR.restarting || null, onclick: () => um.action === 'now' ? startUpdate() : askUpdate() }, um.label),
      um.text && h('span', { class: 'small', role: 'status' }, um.text)),
    h('p', { class: 'small' }, 'The bridge asks GitHub for a release signed by Mote, only when you press it, and installs it once nothing plays.')
  ]
}

function askUpdate (then) {
  const c = updateConfirm()
  confirmBox(c.title, [h('p', {}, c.body)], [{ label: 'update', run: () => startUpdate().then(then) }])
}
function toUpdateRow () {
  BR.focus = 'br-updates'
  if (pageRoute().view === 'bridge') showBridge({ quiet: true }); else location.hash = href.bridge()
}
// An "update the bridge" button away from that row. A link still, so it opens in a new tab as one; a plain press reads
// the bridge anew (BR.info may be of another one at the same address) and asks right there when it can update.
async function pressUpdate (ev) {
  if (ev?.ctrlKey || ev?.metaKey || ev?.shiftKey || ev?.altKey) return
  ev?.preventDefault()
  let info
  try { info = await loadBridgeInfo() } catch (e) { return toast(bridgeError(e.status, e.message), 'bad') }
  if (updatePress(BR.missing ? null : info, { app: !!HOST }) === 'ask') askUpdate(toUpdateRow); else toUpdateRow()
}

async function startUpdate () {
  try {
    const r = await engine.updateBridge()
    if (BR.info && r?.update) BR.info.update = r.update
  } catch (e) { toast(bridgeError(e.status, e.message), 'bad') }
  showBridge({ quiet: true })
}

function askQuit () {
  const q = quitPlan(BR.info)
  confirmBox(q.title, [h('p', {}, q.body)], [{ label: 'quit', danger: true, run: () => quitNow() }])
}

async function quitNow () {
  try { await engine.quitBridge() } catch (e) { toast(bridgeError(e.status, e.message), 'bad'); return }
  BR.gone = BR.info?.pid || true // the process that quit: another one answering means a bridge is back
  toast('The bridge quit.')
  showBridge({ quiet: true })
}

// only: just the choice that also closes out this computer's browsers
function askNewPairing (only = false) {
  const plan = pairingPlan(BR.info, mayAsk(thisPage()))
  confirmBox('new pairing?', plan.lines.map(x => h('p', {}, x)), [
    !only && { label: 'new pairing', danger: true, run: () => newPairing(false, plan) },
    plan.out && { label: CLOSE_OUT, danger: true, run: () => newPairing(true, plan) }
  ].filter(Boolean))
}

async function newPairing (close, plan) {
  let made
  try { made = await engine.rotatePairing(close) } catch (e) {
    toast(pairingFailed(bridgeError(e.status, e.message), e.doorShut), 'bad')
    if (e.doorShut) loadBridgeInfo().then(() => showBridge({ quiet: true }), () => {})
    return
  }
  const proof = made?.proof ?? null
  NOTE.store.drop()
  PROOF.keep(proof) // for every press from now on, in every tab, whichever choice it was
  D.old = proof && engine.liveToken() // an older bridge gives no proof: the other tabs then stay as they always did
  engine.forgetBridge()
  BR.info = null
  const back = plan.back && !close
  if (back) sayDoor('back')
  else toast(close ? 'The bridge has a new pairing. Its link opens in the default browser of its computer.' : plan.after)
  renderMode()
  showBridge({ quiet: true })
  if (back) comeBackIn(proof); else sayOver(D.old, 'ended')
}

function pendingBar (info, plan) {
  if (BR.restarting) return h('div', { class: 'notice bpending', role: 'status' }, h('p', {}, 'The bridge is restarting…'))
  if (!info.pending?.length) return null
  return h('div', { class: 'notice bpending', role: 'status' },
    h('p', {}, plan.changes.replace('It starts again with', 'Waiting for a restart')),
    h('button', { class: 'btn sm', type: 'button', data: { k: 'br-restart-now' }, disabled: BR.restarting || null, onclick: () => askRestart() }, 'restart now'))
}

// under: a line that belongs to the field, below its words (lan mode: the address phones open)
function bridgeField (f, under = null) {
  const id = 'bset-' + f.key
  const err = BR.errors[f.key]
  // what it does, then on a line of its own how it stands
  const note = h('small', { id: id + '-n', class: err ? 'bad' : '' }, err || [f.help, f.more && [' ', docsLink('more', 'bridge', f.more, f.moreKey)], f.note && h('span', { class: 'bnote' + (f.pending ? ' bpend' : '') }, ' ' + f.note)])
  // a figure of its own under the explanation (play from your other Motes: what came from them)
  const figures = f.figures ? h('p', { class: 'small quietline', id: id + '-f' }, f.figures) : null
  const describe = { 'aria-describedby': id + '-n' + (figures ? ' ' + id + '-f' : '') }
  // not offered here: only why, no control
  if (f.kind === 'line') return h('div', { class: 'bfield' }, h('p', { class: 'small quietline', id: id + '-n' }, f.note))
  if (f.kind === 'toggle') {
    return h('div', { class: 'bfield' },
      h('label', { class: 'opt', for: id },
        h('input', { id, type: 'checkbox', checked: f.input || null, disabled: f.locked || !!BR.busy || null, data: { k: id }, ...describe, onchange: ev => saveBridgeField(f.key, ev.target.checked) }),
        f.label),
      note, figures, under)
  }
  const input = h('input', {
    id, type: 'text', inputmode: 'decimal', value: f.input, placeholder: f.empty, autocomplete: 'off', size: 8,
    disabled: f.locked || !!BR.busy || null, 'aria-invalid': err ? 'true' : null, data: { k: id }, ...describe,
    onchange: ev => saveBridgeField(f.key, ev.target.value),
    onkeydown: ev => { if (ev.key === 'Enter') { ev.preventDefault(); saveBridgeField(f.key, ev.target.value) } }
  })
  return h('div', { class: 'bfield' },
    h('label', { class: 'field', for: id }, f.label, h('span', { class: 'bin' }, input, f.unit && h('span', { class: 'unit' }, f.unit))),
    note)
}

// Browsers that connect by themselves (door.js): not one of the settings, it has a file and a request of its own.
function doorField (info) {
  const m = doorModel(info, Date.now() / 1000)
  if (!m) return null
  const id = 'bset-door'; const err = BR.errors.door
  return h('div', { class: 'bfield', data: { pad: 'no' } },
    h('label', { class: 'opt', for: id },
      h('input', { id, type: 'checkbox', checked: m.on || null, disabled: !!BR.busy || null, data: { k: id }, 'aria-describedby': id + '-n', onchange: ev => saveDoor(ev.target.checked) }), DOOR_LABEL),
    h('small', { id: id + '-n', class: err ? 'bad' : '' }, err || [m.help, ' ', docsLink('more', 'bridge', 'browsers-that-connect-by-themselves', 'bset-more-door'),
      m.lines.map(l => h('span', { class: 'bnote' }, l))]),
    m.again && h('p', { class: 'small' }, h('button', { class: 'link', type: 'button', data: { k: 'door-again' }, onclick: () => saveDoor(true) }, 'try again')),
    m.out && h('p', { class: 'small' }, 'To close them out as well: ', h('button', { class: 'link', type: 'button', data: { k: 'door-out' }, onclick: () => askNewPairing(true) }, CLOSE_OUT)))
}
async function saveDoor (on) {
  if (BR.busy) return
  BR.busy = 'door'; delete BR.errors.door
  try { BR.info = await engine.setDoor(on ? turnOn(thisPage()) : { on: false }); doorNews(BR.info); toast('Saved.') } catch (e) {
    BR.errors.door = e.message || 'not saved'
    if (e.status === 409) await loadBridgeInfo().catch(() => {}) // none here any more: the control goes
  }
  BR.busy = null
  showBridge({ quiet: true })
}

async function saveBridgeField (key, raw) {
  const r = parseField(key, raw)
  if (r.error) { BR.errors[key] = r.error; showBridge({ quiet: true }); return }
  delete BR.errors[key]
  if (BR.info?.settings?.[key] === r.value) { showBridge({ quiet: true }); return }
  if (BR.busy) return // one save at a time (the bridge applies them one by one too)
  BR.busy = key
  try {
    BR.info = await engine.saveBridgeSettings({ [key]: r.value })
    if (key === 'cacheLimit') await refreshCache()
    if (key === 'meet') meetSaved(BR.info)
    if (key === 'health' || key === 'incoming' || key === 'fromMotes') { healthInfo({ ...BR.info, health: { ...BR.info.health, on: BR.info.settings?.health } }); repaintHealth() }
    const restart = BR.info.atStart?.includes(key)
    toast(restart ? 'Saved. It applies when the bridge restarts.' : 'Saved.')
  } catch (e) { BR.errors[key] = e.message || 'not saved' }
  BR.busy = null
  showBridge({ quiet: true })
}

async function askRestart () {
  if (!BR.info) try { BR.info = await engine.bridgeInfo() } catch { /* the question then says only what is known */ } // asked from the mark, before any settings were open
  const plan = restartPlan(BR.info, { remote: overLan(location) })
  confirmBox('restart the bridge?', [h('p', {}, plan.changes), plan.warning && h('p', { class: 'notice' }, plan.warning), h('p', {}, plan.effect)].filter(Boolean),
    [{ label: 'restart', run: () => restartNow(plan.cutOff) }])
}

async function restartNow (cutOff) {
  const before = BR.info?.pid
  const until = Date.now() + 45000
  // every request is bounded by the one deadline, so a stalled answer cannot leave the page "restarting…"
  const bounded = p => Promise.race([p, sleep(Math.max(0, until - Date.now())).then(() => { throw new Error('timed out') })])
  BR.restarting = true; showBridge({ quiet: true })
  try { await bounded(engine.restartBridge()) } catch (e) { BR.restarting = false; toast(bridgeError(e.status, e.message), 'bad'); showBridge({ quiet: true }); return }
  // it now listens on its own computer only: nothing to wait for from here
  if (cutOff) { BR.restarting = false; toast('The bridge restarted for its own computer only. This device no longer reaches it.'); return }
  // the same port and token come back; wait for an answer from the new process
  while (Date.now() < until) {
    await sleep(1000)
    const info = await bounded(engine.bridgeInfo()).catch(() => null)
    if (info && info.pid !== before) { // a new process (start times are whole seconds)
      BR.info = info; BR.restarting = false
      await refreshCache(); renderMode()
      toast('Bridge restarted.')
      showBridge({ quiet: true })
      return
    }
  }
  BR.restarting = false
  toast('The bridge did not come back. Start it again by hand.', 'bad')
  showBridge({ quiet: true })
}

// Asks GitHub, only when the button is pressed.
async function checkBridgeUpdate () {
  BR.latest = { checking: true }; showBridge({ quiet: true })
  try {
    const r = await fetch('https://api.github.com/repos/JaminB/mote/releases/latest', { headers: { Accept: 'application/vnd.github+json' }, credentials: 'omit', referrerPolicy: 'no-referrer' })
    if (!r.ok) throw new Error(r.status)
    const tag = (await r.json()).tag_name
    BR.latest = { tag, newer: newerRelease(BR.info?.version, tag) }
  } catch { BR.latest = { error: true } }
  showBridge({ quiet: true })
}

/* ---- other bridges: sharing this bridge's list (metadata only), and the bridges this one connects to ---- */
// Every decision and word is in js/remotes.js. Everything here comes from this bridge at run time and
// lives in memory only (rule 5: the page stores nothing about other bridges), also where the lists are
// merged into the library's views (js/sources.js, SRC): only what the user opens or adds is stored. A name, address or file
// name from another bridge is always text (h() children), never markup.
const R = { vpnAt: null, // the VPN address the owner ticked for links, for this visit only
  vpn: new Set(), // the bridges not reached while a VPN is on here (vpnNear)
  list: [], loaded: false, listings: new Map(), status: new Map(), last: new Map(), asking: new Set(), share: null, shareAt: 0, readAt: 0, used: usedCodes(), // shareAt: the last try; readAt: when the answer in `share` was asked for
  shareDrawn: '', shares: newest(() => engine.share.get()) }
const remotesKnown = () => engine.mode === 'bridge' && !!C.state && 'remotes' in C.state
const remotesOn = () => remotesKnown() && !!C.state.remotes.available

async function loadRemotes () {
  const was = sourcesSig()
  if (!remotesOn()) { R.list = []; R.loaded = engine.mode === 'bridge' && !!C.state; renderScope(); sourcesMoved(was); return }
  try { R.list = await engine.remotes.list() } catch { /* keep what we had */ }
  R.loaded = true
  for (const id of [...R.listings.keys()]) if (!R.list.some(x => x.id === id)) { R.listings.delete(id); R.status.delete(id); R.last.delete(id) }
  renderScope()
  sourcesMoved(was)
  hintsMoved()
}
// A list arrived, changed or left: the library's views show it (merged, sources.js), unless the user is busy there.
function sourcesMoved (was) {
  if (sourcesSig() === was) return
  drawModes() // a queued song may be there again, or away
  const r = pageRoute()
  const calm = $('#modal').hidden && !(view.contains(document.activeElement) && document.activeElement.matches('input'))
  if (calm && REFRESH_VIEWS.has(r.view)) refreshSection()
}

// what to keep of a bridge's list after asking for it (remotes.js mergeListing)
function keepListing (id, l) {
  const keep = mergeListing(R.listings.get(id), l)
  if (keep) R.listings.set(id, keep)
}

async function askListing (id) {
  if (R.asking.has(id)) return
  R.asking.add(id); R.last.set(id, Date.now())
  const was = sourcesSig()
  try {
    const l = checkListing(await engine.remotes.listing(id, R.listings.get(id)?.etag))
    if (l && !l.same) l.entries = l.torrents.map(t => { const e = entryOf(t); e.added = addedMs(e.added); lib.derive(e); return e })
    keepListing(id, l)
    R.status.set(id, l ? 'online' : 'bad')
    R.vpn.delete(id)
  } catch (e) {
    keepListing(id, null); R.status.set(id, statusOf({ status: e.status ?? 0, error: e.message }))
    R.vpn[vpnNear(e) ? 'add' : 'delete'](id)
  }
  // the bridge notes the address this list came from (reached): read it again, so the tile and the
  // library's page name the address and the way it answered on now, not the one of the last full read
  if (R.status.get(id) === 'online') { try { const list = await engine.remotes.list(); if (Array.isArray(list)) R.list = list } catch { /* keep what we had */ } }
  R.asking.delete(id)
  // a library's state shows in the scope switch and on its tile, never in the pivot row
  renderScope()
  const r = pageRoute()
  const calm = $('#modal').hidden && !(view.contains(document.activeElement) && document.activeElement.matches('input'))
  if (r.view === 'on' && r.id === id && calm) showRemote({ quiet: true })
  if (r.view === 'bridges' && calm) showBridges({ quiet: true })
  hintsMoved()
  sourcesMoved(was)
}

// Lists: at start, every 30 s while a bridge's view (or the bridges view) is open, every 2 min otherwise.
setInterval(() => {
  if (!remotesOn()) return
  const r = pageRoute()
  for (const x of R.list) {
    const watching = r.view === 'bridges' || r.view === 'mote' || (r.view === 'on' && r.id === x.id) || SRC.filter === x.id
    if (pollDue({ now: Date.now(), last: R.last.get(x.id) || 0, visible: !document.hidden, watching, busy: !!backgroundHold() })) askListing(x.id)
  }
}, 3000)

// the codes as their rows say them: their seconds left change with every read, the minutes on screen do not
const shareSig = () => JSON.stringify(R.share && { ...R.share, plays: playsNow().map(p => [p.id, p.row.text]) })
const playsNow = () => (playsOf(R.share) || []).map(p => ({ ...p, row: playRow(p, N.data?.pairs, sinceRead(R.readAt, Date.now()), R.used.knows(p.id)) }))
// changed: redraw only when the answer differs from what is on screen (the timer's reads)
async function loadShare ({ changed = false } = {}) {
  const asked = R.shareAt = Date.now()
  try { R.share = await R.shares.load(); R.readAt = asked; R.used.seen(playsOf(R.share), Date.now()) } catch (e) { R.share = shareUnread(R.share, e.status) }
  R.shareAt = Date.now()
  if (pageRoute().view === 'bridges' && $('#modal').hidden && !(changed && R.shareDrawn === shareSig())) showBridges({ quiet: true })
}

function noBridgeHere (head) {
  view.replaceChildren(head, noBridge(BTEXT.needsBridge))
}

// /state gave nothing (the bridge stopped, or one too old to answer it): say so once, with a
// retry, rather than asking again from the view that asked, which would loop as fast as it fails.
function bridgeSilent (viewName, top) {
  if (pageRoute().view !== viewName) return
  view.replaceChildren(top, h('p', { class: 'quietline' }, 'The bridge did not answer. ',
    h('button', { class: 'link', type: 'button', onclick: () => route() }, 'try again')))
}

function leaveForPage (r) {
  S.cur = null; V.hash = null; S.from = S.fromKey = null; closeTheater(false); gc()
  renderTabs(r); renderSubnav(null)
  if (document.activeElement !== qInput) qInput.value = ''
}

// #/devices[/nearby|/sharing]: this device and the libraries linked to it, bridges nearby, sharing this one.
function showBridges ({ quiet = false } = {}) {
  const r = pageRoute()
  if (r.view !== 'bridges') return
  if (!quiet) leaveForPage(r)
  // the sub-pivots learn late what the bridge can do (nearby); never pulled from under the keyboard
  else if (!$('#subnav').contains(document.activeElement)) renderSubnav(null)
  document.title = 'devices · Mote'
  const head = h('h1', { class: 'display' }, BTEXT.title)
  if (r.tab === 'remotes') {
    if (!quiet) meetHint() // the switch is drawn, or drawn anew, when the bridge answers (meetHeard)
    const fk = focusKeyOf(document.activeElement)
    view.replaceChildren(head, ...remotesPane().flat().filter(Boolean))
    if (fk) byFocusKey(fk)?.focus({ preventScroll: true })
    return
  }
  if (engine.mode !== 'bridge') return devicesWithoutBridge(head)
  if (!C.state) {
    view.replaceChildren(head, h('p', { class: 'quietline' }, 'reading the bridge…'))
    refreshCache().then(st => st ? loadRemotes().then(() => showBridges({ quiet: true })) : bridgeSilent('bridges', head))
    return
  }
  if (!remotesKnown()) {
    view.replaceChildren(head, h('p', { class: 'notice' }, BTEXT.tooOld, ' ', setupLink()))
    return
  }
  if (!quiet) { N.opened = Date.now(); N.last = N.searches = 0; N.off = false; if (nearbyOn()) loadNearby() }
  // the sharing state is read whenever it is missing, also after a quiet first draw
  if (!quiet || !R.share) loadShare()
  if (!quiet && onLibraries()) loadSteps()
  if (!quiet) loadRemotes().then(() => { for (const x of R.list) if (!R.last.has(x.id)) askListing(x.id) })
  const fk = focusKeyOf(document.activeElement); const y = scrollY
  const typed = $('#join-q')?.value // a link being typed or pasted survives a redraw
  N.sig = nearbySig()
  const pane = r.tab === 'nearby' ? nearbyPane() : r.tab === 'sharing' ? sharingPane() : librariesPane()
  view.replaceChildren(head, ...pane.flat().filter(Boolean))
  if (typed && $('#join-q')) $('#join-q').value = typed
  if (fk) byFocusKey(fk)?.focus({ preventScroll: true })
  if (quiet) scrollTo(0, y)
}

const localBytes = () => lib.all().reduce((n, e) => n + (e.size || 0), 0)

// The device tiles (nav.js placeRows): one link each, the library filter as a button beside it.
function placesList (rows, extra) {
  return h('ul', { class: 'places' }, rows.map(p => h('li', { class: 'place' + (p.off ? ' off' : '') + (p.filtered ? ' filtered' : '') + (p.self ? ' self' : ''), data: { place: p.id } },
    h('a', { class: 'pmain', href: p.href, data: { k: 'pl:' + p.id } },
      h('span', { class: 'pglyph', 'aria-hidden': 'true' }, icon(p.glyph)),
      h('span', { class: 'pname' }, p.name),
      h('span', { class: 'pstate' }, h('span', { class: 'dot ' + p.dot, 'aria-hidden': 'true' }), p.stateText),
      p.line && h('span', { class: 'pline' }, p.line),
      p.filtered && h('span', { class: 'pshown' }, NAV_TEXT.showingOnly)),
    p.actions.length > 0 && h('div', { class: 'pacts' }, p.actions.map(a => h('button', { class: 'link', type: 'button', data: { k: a.k }, 'aria-label': `${a.label}: ${p.name}`, onclick: () => chooseScope(a.filter, { home: a.filter !== 'all' }) }, a.label))))),
  extra && h('li', { class: 'place add' }, extra))
}

// Without the bridge this browser is the only device; linking another library needs one.
function devicesWithoutBridge (head) {
  const rows = placeRows({ sources: librarySources(), here: { bytes: localBytes(), bridge: false } })
  view.replaceChildren(head,
    placesList(rows, !HOST && h('button', { class: 'pmain', type: 'button', data: { k: 'pl-add' }, onclick: () => bridgeHelp() }, h('span', { class: 'pglyph', 'aria-hidden': 'true' }, '+'), h('span', { class: 'pname' }, NAV_TEXT.link), h('span', { class: 'pline' }, 'needs the bridge'))),
    noBridge(BTEXT.needsBridge))
}

function librariesPane () {
  const u = cacheUsage(C.state?.cache)
  const sep = () => h('span', { class: 'bsep' })
  const rows = placeRows({ sources: librarySources(), remotes: R.list, listings: R.listings, here: { bytes: localBytes(), bridge: true } })
  const add = C.state.remotes.available && h('button', { class: 'pmain', type: 'button', data: { k: 'pl-add' }, onclick: () => { const q = $('#join-q'); q?.scrollIntoView({ block: 'center' }); q?.focus() } },
    h('span', { class: 'pglyph', 'aria-hidden': 'true' }, '+'), h('span', { class: 'pname' }, NAV_TEXT.link), h('span', { class: 'pline' }, 'with a link, or ', nearbyKnown() ? 'from nearby' : 'from another bridge'))
  return [
    placesList(rows, add),
    !C.state.remotes.available && h('p', { class: 'quietline' }, BTEXT.noData),
    // a bridge before 0.7 cannot look nearby: the way to the update is said here, where the libraries are
    !nearbyKnown() && h('p', { class: 'quietline' }, NTEXT.tooOld, ' ', h('a', { class: 'link', href: href.bridge(), onclick: pressUpdate }, 'update')),
    C.state.remotes.available && h('section', { class: 'dsec' }, h('h2', {}, NTEXT.withLink),
      h('form', { class: 'omni', onsubmit: ev => { ev.preventDefault(); const i = ev.target.j; const j = parseJoin(i.value); if (!j) { toast(joinError(400).text, 'bad'); return } i.value = ''; askJoin(j) } },
        h('input', { name: 'j', id: 'join-q', placeholder: BTEXT.connectPlaceholder, 'aria-label': BTEXT.connectPlaceholder, autocomplete: 'off', spellcheck: 'false', data: { k: 'join-q' } }),
        h('button', { class: 'btn', type: 'submit' }, 'connect')),
      !R.list.length && h('p', { class: 'quietline' }, BTEXT.noneYet, ' ', nearbyOn() && h('a', { class: 'link', href: href.devices('nearby') }, 'look nearby'), stepLine(BTEXT.noneStep))),
    stepsPart(),
    h('section', { class: 'dsec' }, h('h2', {}, BTEXT.thisBridge),
      h('p', { class: 'bline' }, h('span', {}, h('span', { class: 'dot live' }), ' connected'), u.text && [sep(), h('span', {}, u.text)],
        sep(), h('a', { class: 'link', href: href.disk() }, 'on disk'), sep(), h('a', { class: 'link', href: href.bridge() }, 'settings')))
  ]
}

function nearbyPane () {
  if (!nearbyKnown()) return [h('p', { class: 'quietline' }, NTEXT.tooOld, ' ', h('a', { class: 'link', href: href.bridge(), onclick: pressUpdate }, 'update'))]
  if (!nearbyOn()) return [h('p', { class: 'quietline' }, BTEXT.noData)]
  return [h('section', { class: 'dsec' }, h('h2', {}, NTEXT.nearby), seenParts(), ...nearbyList().filter(Boolean))]
}

function sharingPane () {
  const s = R.share
  const st = shareState(s)
  R.shareDrawn = shareSig()
  return [h('section', { class: 'dsec' }, h('h2', {}, BTEXT.sharing),
    h('p', {}, shareLine(s, nearbyOn(), !!N.data?.lends)),
    s?.available && st === 'off' && h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', data: { k: 'sh-on' }, onclick: askShare }, BTEXT.shareButton)),
    // on, but not started: the wish is saved on the bridge, so the way to take it back is always here
    st === 'waiting' && !s.on && h('div', { class: 'actions' }, h('button', { class: 'btn sec', type: 'button', data: { k: 'sh-off' }, onclick: stopSharing }, BTEXT.shareCancel)),
    s?.on && (addrLines(s).length
      ? h('p', { class: 'addrs' }, addrLines(s).map(a => h('span', { class: 'addrline' }, h('span', { class: 'mono addr' }, a.addr), ' ', h('span', { class: 'addrkind' }, a.label))))
      : st === 'on' && h('p', { class: 'mono addr' }, BTEXT.noAddress)),
    s?.on && vpnNote(s) && h('p', { class: 'small' }, vpnNote(s)),
    s?.on && vpnTick(s) && h('label', { class: 'opt', data: { pad: 'no' } },
      h('input', { type: 'checkbox', checked: R.vpnAt === vpnTick(s).at || null, data: { k: 'sh-vpn' }, onchange: ev => { R.vpnAt = ev.target.checked ? vpnTick(s).at : null; showBridges({ quiet: true }) } }),
      h('span', {}, vpnTick(s).label, h('small', { class: 'small' }, vpnTick(s).hint))),
    s?.on && nearbyOn() && N.data && allowParts(N.data),
    s?.on && [
      h('h3', {}, NTEXT.links),
      s.links?.length > 0 && h('div', { class: 'list' }, s.links.map((l, i) => linkRow(s, l, i))),
      st === 'on' && h('p', { class: 'small' }, linkNote(s, R.vpnAt)),
      playsNow().length > 0 && [h('h3', {}, LTEXT.codes), h('div', { class: 'list' }, playsNow().map((p, i) => codeRow(p, i)))],
      h('div', { class: 'actions' },
        h('button', { class: 'btn sec sm', type: 'button', data: { k: 'sh-new' }, onclick: askNewLink }, 'new link'),
        h('button', { class: 'btn sec sm', type: 'button', data: { k: 'sh-off' }, onclick: stopSharing }, 'stop sharing'))
    ]), askedPart()]
}

function linkRow (s, l, i) {
  const link = shareLink(linkBase(location, s.site), s, l.key, R.vpnAt)
  return h('div', { class: 'row' },
    h('div', { class: 'ficon' }, icon('link')),
    h('div', { class: 'rmain' }, h('span', { class: 'rt' }, 'link ' + (i + 1)), h('div', { class: 'rs' }, h('span', {}, linkLine(l, Date.now() / 1000)))),
    h('div', { class: 'ract' },
      link && h('button', { class: 'btn sec sm', type: 'button', data: { k: 'cp:' + l.id }, onclick: () => copyText(link, BTEXT.linkCopied) }, 'copy link'),
      link && h('button', { class: 'btn sec sm', type: 'button', data: { k: 'qr:' + l.id }, 'aria-label': `QR code of link ${i + 1}`, onclick: () => qrOfLink(l, link, 'link ' + (i + 1)) }, 'qr'),
      h('button', { class: 'link danger', type: 'button', data: { k: 'rv:' + l.id }, 'aria-label': `Revoke link ${i + 1}`, onclick: () => askRevoke(l) }, 'revoke')))
}

// One code that may also play from here (0.10): its time, or who used it.
function codeRow (p, i) {
  const n = 'code ' + (i + 1)
  return h('div', { class: 'row' },
    h('div', { class: 'ficon' }, icon('link')),
    h('div', { class: 'rmain' }, h('span', { class: 'rt' }, n), h('div', { class: 'rs' }, h('span', {}, p.row.text))),
    h('div', { class: 'ract' },
      p.row.state === 'open' && p.key && shareLink('', R.share, p.key) && h('button', { class: 'btn sec sm', type: 'button', data: { k: 'cq:' + p.id }, 'aria-label': `Show ${n}`, onclick: () => showCode(p) }, 'show the code'),
      h('button', { class: 'link danger', type: 'button', data: { k: 'cr:' + p.id }, 'aria-label': `${p.row.act === 'revoke' ? 'Revoke' : 'Remove'} ${n}`, onclick: () => p.row.act === 'revoke' ? askRevokeCode(p) : revokeCode(p) }, p.row.act)))
}
async function revokeCode (p) {
  try { await R.shares.after(N.reads.after(engine.share.revoke(p.id))); if (p.row.act === 'revoke') toast(LTEXT.revoked) } catch (e) { toast(revokeError(e.status), 'bad') }
  await Promise.all([refreshCache(), loadNearby()]); loadShare()
}
function askRevokeCode (p) {
  confirmBox(p.row.pair ? NTEXT.removeAsk(p.row.pair.name) : 'revoke this code?', [h('p', {}, revokeWords(p.row, R.share?.links?.length > 0))], [{ label: 'revoke', danger: true, padNo: true, run: () => revokeCode(p) }])
}
// The code on screen, with its time; it goes as soon as a device used it or it is over.
async function showCode (p) {
  await loadShare({ changed: true })
  const now = () => playsNow().find(x => x.id === p.id)
  const link = now()?.row.state === 'open' && now().key && shareLink(linkBase(location, R.share.site), R.share, now().key)
  if (!link) { toast(shareLink('', R.share, p.key) ? LTEXT.gone : BTEXT.noAddress, 'bad'); return }
  const left = h('p', { class: 'codeleft' })
  const tick = () => {
    if (!left.isConnected && close) { clearInterval(t); return }
    const c = now()
    if (c?.row.state !== 'open') { clearInterval(t); close(); toast(c?.row.pair ? `${c.row.pair.name} used your code` : c?.row.state === 'used' ? 'Your code was used' : LTEXT.gone); return }
    const text = `For one device, once. ${leftWords(c.left - sinceRead(R.readAt, Date.now()))}.`
    if (left.textContent !== text) left.textContent = text
  }
  let close = null
  const t = setInterval(tick, 1000)
  tick()
  close = showQr(link, LTEXT.box, [left, h('p', {}, stepLine(LTEXT.qrStep)), h('p', { class: 'small' }, LTEXT.qr)])
  if (!close) clearInterval(t)
}

// The computer's address can change while the pane is open (0.10): read it again before the code is shown.
async function qrOfLink (l, link, title) {
  if (keepsWish(R.share)) {
    await loadShare({ changed: true })
    if (!R.share.links?.some(x => x.id === l.id)) return // revoked meanwhile: the list says so
    link = shareLink(linkBase(location, R.share.site), R.share, l.key, R.vpnAt)
    if (!link) { toast(R.share.addrVpn ? BTEXT.vpnOnly : BTEXT.noAddress, 'bad'); return }
  }
  showQr(link, title)
}

function askShare () {
  confirmBox(BTEXT.shareAsk, (nearbyOn() ? (N.data?.lends ? BTEXT.shareBodyLends : BTEXT.shareBodyNearby) : BTEXT.shareBody).map(p => h('p', {}, p)), [{
    label: 'share',
    run: async () => {
      try { R.share = await R.shares.after(engine.share.set(shareChange(true, R.share))) } catch (e) {
        if (e.late) await loadShare() // it may have been done all the same
        if (!e.late || !['on', 'waiting'].includes(shareState(R.share))) { toast('Could not start sharing: ' + e.message, 'bad'); await refreshCache(); showBridges({ quiet: true }); return }
      }
      toast(shareDone(R.share))
      try {
        // "can find this computer by name", as the dialog said. Refused without a home network (Tailscale only).
        if (nearbyOn() && shareState(R.share) === 'on') N.data = checkNearby(await N.reads.after(engine.nearby.set({ here: true })).catch(() => N.reads.load()))
      } catch (e) { toast(e.message, 'bad') }
      await refreshCache(); showBridges({ quiet: true })
    }
  }])
}
async function stopSharing () {
  try { R.share = await R.shares.after(engine.share.set(shareChange(false))); toast(BTEXT.sharingStopped) } catch (e) { toast(e.message, 'bad'); if (e.late) await loadShare() }
  await refreshCache(); showBridges({ quiet: true })
}
async function newShareLink ({ play = false } = {}) {
  const was = R.share
  try { R.share = await R.shares.after(engine.share.newLink({ play })); R.shareAt = R.readAt = Date.now() } catch (e) {
    if (play && e.status === 409) { codesFull(); return }
    if (e.late) await loadShare() // it may have been made all the same: a new code is then shown below
    if (!e.late || !(play && madeNow(was, R.share))) toast(e.status === 409 ? BTEXT.linksFull : play && e.status === 403 ? LTEXT.notHere : e.message, 'bad')
  }
  showBridges({ quiet: true })
  const made = play && madeNow(was, R.share)
  if (made) showCode(made)
}
// With a bridge that makes play links (0.10) the owner first says which kind; without, a press makes a link, as before.
function askNewLink () {
  if (!playsOf(R.share)) return newShareLink()
  const box = h('input', { type: 'checkbox', data: { k: 'nl-play' }, 'aria-describedby': 'nl-note' })
  confirmBox(LTEXT.newLink, [h('p', {}, LTEXT.listOnly),
    overLan(location)
      ? h('p', { class: 'small' }, LTEXT.notHere)
      : h('label', { class: 'opt playbox', data: { pad: 'no' } }, box, h('span', {}, LTEXT.box, h('small', { id: 'nl-note' }, LTEXT.boxNote)))
  ], [{ label: LTEXT.make, padNo: true, run: () => newShareLink({ play: box.checked }) }])
}
// All 8 places taken: the codes themselves, each with its revoke.
async function codesFull () {
  await Promise.all([loadShare({ changed: true }), loadNearby()])
  confirmBox(LTEXT.newLink, [h('p', {}, LTEXT.full), h('ul', { class: 'codelist' }, playsNow().map((p, i) => p.row.act === 'revoke' && h('li', {},
    h('span', {}, `code ${i + 1}`, h('small', {}, p.row.text)),
    h('button', { class: 'link danger', type: 'button', data: { pad: 'no' }, 'aria-label': `Revoke code ${i + 1}`, onclick: () => askRevokeCode(p) }, 'revoke'))))], [])
}
function askRevoke (l) {
  confirmBox(BTEXT.revokeAsk, [h('p', {}, BTEXT.revokeBody)], [{
    label: 'revoke',
    danger: true,
    run: async () => {
      try { await R.shares.after(engine.share.revoke(l.id)); toast(BTEXT.linkRevoked) } catch (e) { toast(revokeError(e.status), 'bad') }
      await refreshCache(); loadShare()
    }
  }])
}

// #j=…: the fragment leaves the URL at once; nothing is contacted before "connect" is pressed.
function askJoin (j) {
  const addr = `${j.ip}:${j.port}`
  if (engine.mode !== 'bridge') {
    const url = joinLink(linkBase(location), j)
    const send = navigator.share && { label: 'send link', run: () => navigator.share({ url }).catch(() => {}) }
    const copy = { label: 'copy link', run: () => copyText(url, BTEXT.linkCopied) }
    const phone = joinOnPhone(detectPlatform({ ua: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints }))
    if (phone && !LOOK.on) {
      confirmBox(phone.title, [phone.lines.map(t => h('p', {}, asStep(t))), h('p', {}, docsLink('how to pair a phone', 'remotes', 'pair-a-phone'))].flat(), send ? [{ ...copy, quiet: true }, send] : [copy])
      return
    }
    const el = LOOK.on ? h('p', {}, h('span', { class: 'looking', role: 'status' }, lookText()), ' ', LOOK_TEXT.join) : h('p', {}, BTEXT.needsBridge)
    if (LOOK.on) joinWaits = { l: { join: j }, el }
    confirmBox(BTEXT.connectAsk, [h('p', { class: 'mono' }, addr), el], [{ ...copy, quiet: true }, !HOST && { label: LOOK.on ? 'bridge setup' : 'get the bridge', run: () => { keepLink({ join: j }); bridgeHelp() } }].filter(Boolean))
    return
  }
  if (isPlayKey(j.key)) return askPlay(j)
  const name = h('input', { id: 'join-name', type: 'text', placeholder: BTEXT.namePlaceholder, maxlength: MAX_NAME, autocomplete: 'off', spellcheck: 'false', data: { pad: 'no' } })
  confirmBox(BTEXT.connectAsk, [
    h('p', { class: 'mono' }, joinAddrs(j).flatMap((t, i) => i ? [h('br'), t] : [t])),
    h('p', {}, BTEXT.connectBody),
    h('label', { class: 'field', for: 'join-name' }, 'name ', name)
  ], [{ label: 'connect', padNo: true, run: () => doJoin(j, cleanName(name.value)) }])
  name.focus()
}

// A play link (0.10): what the press agrees to, then one request, which is never repeated by the page.
async function askPlay (j) {
  const [share, info] = await Promise.all([engine.share.get().catch(() => null), engine.bridgeInfo().catch(() => null)])
  if (share && !playsOf(share)) {
    confirmBox(BTEXT.connectAsk, [h('p', {}, LTEXT.tooOld)], [{ label: 'the bridge’s page', run: () => { location.hash = href.bridge() } }])
    return
  }
  if (overLan(location)) { confirmBox(BTEXT.connectAsk, [h('p', {}, LTEXT.notOwn)], []); return }
  const available = motesAvailable(info); const on = info?.settings?.fromMotes ?? null
  const name = h('input', { id: 'join-name', type: 'text', placeholder: BTEXT.namePlaceholder, maxlength: MAX_NAME, autocomplete: 'off', spellcheck: 'false', data: { pad: 'no' } })
  confirmBox(LTEXT.connectAsk, [
    h('p', { class: 'mono' }, joinAddrs(j).flatMap((t, i) => i ? [h('br'), t] : [t])),
    ...consentLines({ available, on }).map((t, i) => h('p', { class: i ? 'small' : null }, t)),
    h('label', { class: 'field', for: 'join-name' }, 'name ', name)
  ], [{ label: 'connect', padNo: true, run: () => doPlay(j, cleanName(name.value), available === true && on === false) }])
  name.focus()
}
async function doPlay (j, name, turnOn) {
  const said = h('p', { role: 'status' }, LTEXT.busy)
  const close = modal(h('h3', {}, 'connect'), said, h('div', { class: 'foot' }, h('span', {}), h('span', { class: 'acts' }, h('button', { class: 'btn sm sec', type: 'button', onclick: () => close() }, 'close'))))
  let r
  // First the setting the dialog named: a page reloaded during the claim would leave the bridge connected without it.
  // A claim that fails does not take it back: another one, here or in another tab, may count on it by then.
  let turned = null
  if (turnOn) try { BR.info = await engine.saveBridgeSettings({ fromMotes: true }); healthInfo(BR.info); turned = true } catch { turned = false }
  try { r = await engine.remotes.play({ ...j, name }) } catch (e) {
    const text = codeFailed(e, j, name, turned)
    if (said.isConnected) said.replaceChildren(...text); else toast(text, 'bad')
    loadRemotes(); return
  }
  const here = said.isConnected
  if (here) close()
  toast(joinDone(r))
  if (turned === false) toast(LTEXT.unsaved, 'bad')
  const old = (Array.isArray(r.same) ? r.same : []).map(id => R.list.find(x => x.id === id)).filter(Boolean)
  await refreshCache(); await loadRemotes()
  R.last.delete(r.id); R.listings.delete(r.id); R.status.delete(r.id)
  if (here) location.hash = href.on(r.id)
  askListing(r.id)
  if (old.length) {
    confirmBox(LTEXT.sameAsk, [h('p', {}, sameWords(old.map(x => x.name)))], [{
      label: 'remove',
      danger: true,
      padNo: true,
      run: async () => {
        for (const x of old) try { await engine.remotes.remove(x.id); R.listings.delete(x.id); R.status.delete(x.id); R.last.delete(x.id) } catch (e) { toast(e.message, 'bad') }
        await refreshCache(); await loadRemotes(); route()
      }
    }])
  }
}

// why a code did not connect, and what is to be done about it
function codeFailed (e, join, name, turned) {
  const words = codeError(e.status, e.why, e.message, joinAddrs(join).join(' or ')) + (turned ? ' ' + LTEXT.staysOn : '')
  return [words, ...codeSteps(e.status, e.why, e.message, { name, mine: N.data?.name }).map(stepLine)]
}
async function doJoin (j, name) {
  try {
    let r
    for (const [i, x] of joinTries(j, nearbyKnown()).entries()) {
      try { r = await engine.remotes.add({ ...x, name }); break } catch (e) { if (i || !j.alt || nearbyKnown() || statusOf({ status: e.status ?? 0, error: e.message }) !== 'offline') throw e }
    }
    toast(joinDone(r))
    await refreshCache(); await loadRemotes()
    R.last.delete(r.id); R.listings.delete(r.id); R.status.delete(r.id)
    location.hash = href.on(r.id)
    askListing(r.id)
  } catch (e) { const w = joinError(e.status ?? 0, e.message, `${j.ip}:${j.port}`); toast([w.text, ...(w.steps || []).map(stepLine)], 'bad') }
}

function askRename (x) {
  const name = h('input', { id: 'rename-q', type: 'text', value: x.name, maxlength: MAX_NAME, autocomplete: 'off', spellcheck: 'false' })
  confirmBox('rename ' + x.name, [h('label', { class: 'field', for: 'rename-q' }, 'name ', name)], [{
    label: 'rename',
    run: async () => {
      const n = cleanName(name.value)
      if (!n) return
      try { await engine.remotes.rename(x.id, n) } catch (e) { toast(e.message, 'bad') }
      await loadRemotes(); route()
    }
  }])
  name.focus()
}

function askRemove (x) {
  const both = !!x.pair && !!N.data?.pairs.some(p => p.pid === x.pair)
  confirmBox(BTEXT.removeAsk(x.name), [h('p', {}, both ? NTEXT.removeBoth : x.via === 'nearby' ? BTEXT.removeBodyNearby : BTEXT.removeBody)], [{
    label: 'remove',
    danger: true,
    run: async () => {
      try { await engine.remotes.remove(x.id, both); if (both) loadNearby() } catch (e) { toast(e.message, 'bad') }
      R.listings.delete(x.id); R.status.delete(x.id); R.last.delete(x.id)
      await refreshCache(); await loadRemotes()
      if (pageRoute().view === 'on') location.hash = href.bridges(); else showBridges({ quiet: true })
    }
  }])
}

/* ---- bridges nearby: finding them, asking, and the owner's allow or deny (js/nearby.js decides and words) ---- */
const N = {
  data: null, asking: 0, fresh: 0, loading: null, at: 0, // GET /nearby; fresh: the devices a code let in, not acknowledged (_new)
  reads: newest(() => engine.nearby.get()), // every change goes through reads.after, so an older read cannot undo it on screen
  found: [], searches: 0, run: 0, opened: 0, last: 0, busy: false, off: false, // searches, while the bridges view is open
  starting: null, mine: new Set(), // the asks this page started: it says so when one is allowed
  sig: '', prompt: '', rid: null, shownAt: 0, answering: false,
  boxed: null, // { rid, on }: "share files with it" on the card, as it stands
  ticked: null, // the request whose box is ticked, on the card of a bridge before 0.11 (never by default)
  remotes: null, // GET /remotes as read for the card that asks (connect.js returning); null: not known
  typed: null // the digits typed so far (typeDigits)
}
const nearbyKnown = () => engine.mode === 'bridge' && !!C.state && 'nearby' in C.state
const nearbyOn = () => nearbyKnown() && !!C.state.nearby.available
const askbar = $('#askbar')

const revokedIds = () => new Set(R.list.filter(x => R.status.get(x.id) === 'revoked').map(x => x.id))
const nearbyModel = () => nearbyRows({
  found: N.found, off: N.off, out: N.data?.out, remotes: R.list, starting: N.starting, timed: !!N.data?.timed, revoked: revokedIds()
})
const seenNow = () => seenLine(N.data, { share: R.share, back: comesBack(R.share, N.data), lan: overLan(location) })
// what the view shows of it: redrawn only when that changes, so a press never lands on a replaced button
const nearbySig = () => JSON.stringify([nearbyModel(), seenNow(), emptyLine(N.found.length, N.searches), N.off, N.data && [nearbyLine(N.data), N.data.held > 0, N.data.pairs.map(p => [pairLine(p, Date.now() / 1000), p.stream, p.isNew, W.can && fetchRow(p)]), N.data.lends, N.data.blocked]])
function drawNearby () {
  drawAsk()
  const typing = view.contains(document.activeElement) && document.activeElement.matches('input:not([type=checkbox]), select')
  if (pageRoute().view === 'bridges' && $('#modal').hidden && !typing && C.state && N.sig !== nearbySig()) showBridges({ quiet: true })
}

function loadNearby () {
  const asked = N.at = Date.now()
  const run = N.run
  N.loading ||= N.reads.load().then(j => {
    N.data = checkNearby(j); R.used.read(asked)
    // answers show as they come in
    N.found = mergeHeard(N.found, N.data?.search, { asked: run, now: N.run, busy: N.busy })
  }, () => {}).finally(() => {
    N.loading = null
    for (const o of N.data?.out || []) if (N.mine.has(o.id) && o.state !== 'wait') {
      N.mine.delete(o.id)
      if (o.state === 'yes') { if (CN.asks.has(o.id)) connectedBy(o, CN.asks.get(o.id)); else askAllowed(o) }
    }
    settleOwed()
    drawNearby()
  })
  return N.loading
}

engine.onAsk(n => {
  if (n === N.asking) return
  N.asking = n
  N.reads.changed()
  if (!n && N.data) N.data.asking = []
  loadNearby()
})
// a device came in with a play link (0.10): its notice stays until the owner says it is theirs or removes it
engine.onNew(n => {
  if (n === N.fresh) return
  N.fresh = n
  N.reads.changed()
  loadNearby()
})
document.addEventListener('fullscreenchange', () => drawAsk())

setInterval(() => {
  if (engine.mode !== 'bridge') return
  if (document.getElementById('asked-list') && !document.hidden && Date.now() - W.at >= 3000) loadWants()
  const r = pageRoute()
  if (!Y.none && onLibraries() && !document.hidden && Date.now() - Y.at >= (Y.data?.devices.length ? 5000 : 30000)) loadSteps()
  // searching only while the nearby pane is open; the sharing pane still reads who was let in (allowParts)
  const here = r.view === 'bridges' && r.tab === 'nearby'
  const reading = here || (r.view === 'bridges' && r.tab === 'sharing')
  if (here && nearbyOn() && searchDue({ now: Date.now(), opened: N.opened, last: N.last, visible: !document.hidden, busy: N.busy, off: N.off })) searchNearby()
  if (N.busy && N.data?.search && !document.hidden && Date.now() - N.at >= 500) loadNearby()
  if (r.view === 'bridges' && r.tab === 'sharing' && shareDue(R.share, { now: Date.now(), at: R.shareAt, visible: !document.hidden })) loadShare({ changed: true })
  const wait = N.asking > 0 || N.mine.size > 0 ? 2000 : reading && nearbyOn() ? 5000 : pairsDue(N.fresh, N.data?.pairs) ? 3000 : CN.owed ? 5000 : 0
  if (wait && (!document.hidden || N.mine.size) && Date.now() - N.at >= wait) loadNearby()
}, 500)

async function searchNearby () {
  N.busy = true
  N.run++
  try {
    N.found = checkFound(await engine.nearby.search())
    N.searches++
    N.run++ // a poll of this search still under way must not bring back what this answer replaced
    // a bridge that did not answer is here again, perhaps at a new address
    const back = N.found.filter(f => f.known && R.status.get(f.known) === 'offline')
    if (back.length) { await loadRemotes(); for (const f of back) askListing(f.known) }
  } catch (e) { if (e.status === 409) N.off = true } // 429: another page is searching
  N.busy = false; N.last = Date.now()
  drawNearby()
}

async function askNearby (bid, name) {
  if (N.starting) return
  N.starting = bid; drawNearby()
  let o = null
  try {
    o = checkOut(await N.reads.after(engine.nearby.ask(bid)))
    if (o?.state === 'wait') N.mine.add(o.id)
    if (o && N.data) N.data.out = [...N.data.out.filter(x => x.bid !== bid), o]
  } catch (e) {
    const w = askError(e.status ?? 0, e.message, name)
    toast(w.text, 'bad')
    if (w.again) { N.found = N.found.filter(f => f.bid !== bid); N.last = 0 }
  }
  N.starting = null
  await loadNearby()
  return o
}
async function cancelAsk (id) {
  N.mine.delete(id)
  try { await N.reads.after(engine.nearby.cancel(id)) } catch (e) { toast(e.message, 'bad') }
  loadNearby()
}
async function askAllowed (o) {
  // nothing was said about files when it was asked, so its card for the other way round starts unticked
  if (N.data?.timed) CN.back.push({ name: o.name, ip: o.addr.split(':')[0], at: Date.now(), tick: false, rid: o.remote })
  toast(NTEXT.connected(o.name))
  R.last.delete(o.remote); R.listings.delete(o.remote); R.status.delete(o.remote)
  await refreshCache(); await loadRemotes()
  if (o.remote) askListing(o.remote)
  // only for someone still waiting there: never pulled away from what they went on to
  if (o.remote && pageRoute().view === 'bridges' && $('#modal').hidden) location.hash = href.on(o.remote)
}
// from a bridge's own page, after it took the access away
async function askAgain (x) {
  location.hash = href.devices('nearby')
  if (!N.found.some(f => f.known === x.id)) await searchNearby()
  const f = N.found.find(e => e.known === x.id)
  if (f) askNearby(f.bid, f.name); else toast(`${x.name} is not on this network right now.`, 'bad')
}

// Can others find this computer, and the press that changes it (data-pad="no": the owner's own, never a remote's)
function seenParts () {
  const l = seenNow()
  return l && h('div', { class: 'seen' },
    h('p', {}, l.text, l.acts.map((a, i) => [i ? ' · ' : ' ', h('button', { class: 'link', type: 'button', data: { k: 'seen:' + (a.id || a.label), pad: 'no' }, onclick: () => a.id === 'share' ? shareHere() : changeNearby(a.change) }, a.label)])),
    l.note && h('p', { class: 'small' }, l.note))
}
// sharing on, where the line says that it is off; no link for the list is made (connect.js openPlan does the same)
async function shareHere () {
  try { R.share = await R.shares.after(engine.share.set({ ...shareChange(true, R.share), link: false })) } catch (e) { toast(e.message, 'bad'); await loadShare({ changed: true }) }
  await Promise.all([refreshCache(), loadNearby()])
  showBridges({ quiet: true })
}

function nearbyList () {
  const rows = nearbyModel()
  const none = N.off ? '' : emptyLine(rows.filter(x => !x.linked).length, N.searches)
  return [
    N.off && h('p', { class: 'quietline' }, NTEXT.off, ' ', fieldLink('discover', 'settings', { k: 'near-settings' })),
    none && h('p', { class: 'quietline', role: 'status' }, none, none === NTEXT.nothing && stepLine(NTEXT.nothingStep)),
    none && h('p', { class: 'quietline' }, NTEXT.onlyBridges, ' ', h('a', { class: 'link', href: href.devices('remotes') }, 'remotes'), '.'),
    rows.length > 0 && h('div', { class: 'list' }, rows.map(x => h('div', { class: 'row', data: { near: x.state } },
    h('div', { class: 'ficon' }, h('span', { class: 'dot ' + (x.state === 'wait' ? 'wait' : x.state === 'known' ? 'live' : ''), 'aria-hidden': 'true' })),
    h('div', { class: 'rmain' }, h('span', { class: 'rt' }, x.name),
      h('div', { class: 'rs' }, h('span', x.text ? { role: 'status' } : { class: 'mono addr' }, x.text || x.addr)),
      x.note && h('div', { class: 'rs' }, h('span', {}, x.note)),
      x.steps?.map(stepLine)),
    h('div', { class: 'ract' },
      x.act === 'ask' && h('button', { class: 'btn sm' + (x.state === 'found' ? '' : ' sec'), type: 'button', data: { k: 'nb:' + x.bid }, 'aria-label': `Ask ${x.name} for access`, onclick: () => askNearby(x.bid, x.name) }, x.state === 'found' ? 'ask' : 'ask again'),
      x.act === 'cancel' && h('button', { class: 'btn sec sm', type: 'button', data: { k: 'nb:' + x.bid }, 'aria-label': `Stop asking ${x.name}`, onclick: () => cancelAsk(x.id) }, 'cancel'),
      x.act === 'open' && h('a', { class: 'btn sec sm', href: href.on(x.id), data: { k: 'nb:' + (x.bid || x.id) }, 'aria-label': 'Open ' + x.name }, 'open')))))]
}

async function changeNearby (change) {
  try { N.data = checkNearby(await N.reads.after(engine.nearby.set(change))); if (change.asks === false) toast(NTEXT.stopped) } catch (e) { toast(e.message, 'bad') }
  drawNearby()
}
const stopAsksLine = () => h('p', { class: 'small' }, NTEXT.held, ' ', h('button', { class: 'link', type: 'button', data: { k: 'ask-stop' }, onclick: () => changeNearby({ asks: false }) }, NTEXT.stopAsks))

// The owner's side: can this computer be found here, and who was let in.
function allowParts (n) {
  const line = nearbyLine(n)
  const person = (name, words, k, label, run, aria, extra, tag, below) => h('div', { class: 'row' },
    h('div', { class: 'ficon' }, h('span', { class: 'dot', 'aria-hidden': 'true' })),
    h('div', { class: 'rmain' }, h('span', { class: 'rt' }, name), tag && h('span', { class: 'tag new' }, LTEXT.isNew), h('div', { class: 'rs' }, h('span', {}, words)), below),
    h('div', { class: 'ract' }, extra, h('button', { class: 'link' + (label === 'remove' ? ' danger' : ''), type: 'button', data: { k }, 'aria-label': aria, onclick: run }, label)))
  // 0.9: whether this allowed bridge may play what this computer has downloaded (data-pad="no": the owner's own press)
  const streams = p => n.lends && h('label', { class: 'opt pstream', data: { pad: 'no' } },
    h('input', { type: 'checkbox', checked: p.stream || null, data: { k: 'ps:' + p.pid }, 'aria-label': NTEXT.streamAsk(p.name), onchange: ev => setStream(p, ev.target.checked) }), NTEXT.streamRow)
  return [
    h('h3', {}, NTEXT.here),
    h('p', {}, line.text, ' ', line.act && h('button', { class: 'link', type: 'button', data: { k: 'nb-vis' }, onclick: () => changeNearby(line.act.change) }, line.act.label),
      line.more && [' · ', h('button', { class: 'link', type: 'button', data: { k: 'nb-more' }, onclick: () => changeNearby(line.more.change) }, line.more.label)]),
    n.held > 0 && stopAsksLine(),
    h('h3', {}, NTEXT.allowed),
    W.can && n.pairs.some(p => fetchRow(p)) && h('p', { class: 'small mayintro' }, introOf({ own: ownPage(), way: wayOf(gateHere()) }), ' ', docsLink('more', 'bridge', 'download-for-another-mote', 'want-more')),
    n.pairs.length
      ? h('div', { class: 'list' }, n.pairs.map(p => person(p.name, pairLine(p, Date.now() / 1000) + (p.isNew && p.back ? ' · ' + backLine(p) : ''), 'pr:' + p.pid, 'remove', () => askUnpair(p), 'Remove ' + p.name, [p.isNew && h('button', { class: 'btn sec sm', type: 'button', data: { k: 'pn:' + p.pid, pad: 'no' }, 'aria-label': `${p.name} is mine`, onclick: () => sawPair(p) }, LTEXT.mine)], p.isNew, mayPart(p, streams(p)))))
      : h('p', { class: 'quietline' }, NTEXT.noOne),
    n.blocked.length > 0 && [h('h3', {}, NTEXT.blocked),
      h('div', { class: 'list' }, n.blocked.map(b => person(b.name, blockedLine(b), 'bl:' + b.bid, 'unblock', () => afterNearby(engine.nearby.unblock(b.bid)), 'Unblock ' + b.name)))]
  ]
}
const afterNearby = p => N.reads.after(p).catch(e => toast(e.message, 'bad')).then(loadNearby)
// The notice of a device that used a code, in the asking card's place.
function drawNewPair (n) {
  askCard('new' + JSON.stringify(n), n.pid, `${n.title}. ${n.text}`, LTEXT.region, press => [
    h('p', { class: 'askt' }, n.title, n.count && h('span', { class: 'askn' }, n.count)),
    h('p', { class: 'askc' }, h('span', {}, h('span', { class: 'mono addr' }, n.ip), h('br'), n.text)),
    h('div', { class: 'askacts' },
      h('button', { class: 'btn', type: 'button', data: { k: 'new-mine' }, 'aria-label': `${n.name} is mine`, onclick: press(() => sawPair(n)) }, LTEXT.mine),
      h('button', { class: 'btn sec', type: 'button', data: { k: 'new-remove' }, 'aria-label': 'Remove ' + n.name, onclick: press(() => askUnpair(n)) }, LTEXT.remove))])
}
/** Another card in that place. id: a new one says `said` to a screen reader, and a press counts only once it has stood a moment; pad: a remote may press it. */
function askCard (sig, id, said, label, nodes, pad = false) {
  if (sig === N.prompt) return
  N.prompt = sig
  const same = id === N.rid
  if (!same) { N.rid = id; N.shownAt = performance.now(); $('#asksay').textContent = said }
  const had = askbar.querySelector('.askcard')
  const inIt = !!had?.contains(document.activeElement)
  const fk = inIt && same ? document.activeElement.dataset.k : null // never on to another one's button
  had?.remove()
  const press = f => () => { if (pressOk(N.shownAt, performance.now())) f() }
  askbar.append(h('div', { class: 'askcard', role: 'group', 'aria-label': label, data: pad ? null : { pad: 'no' } }, nodes(press)))
  if (inIt) { const b = fk && askbar.querySelector(`[data-k="${fk}"]`); if (b) b.focus({ preventScroll: true }); else askedFocus() }
}
// "it is mine": from here on this Mote asks that device too, where its claim offered that (connect.js)
async function sawPair (p) {
  let done = false
  try { N.data = checkNearby(await N.reads.after(engine.nearby.seen(p.pid, p.back))); done = true } catch (e) { toast(e.message, 'bad'); await loadNearby() }
  drawNearby()
  if (done && p.back) await playsBack(p)
}
async function setStream (p, on) {
  try {
    N.data = checkNearby(await N.reads.after(engine.nearby.stream(p.pid, on)))
    toast(on ? NTEXT.streamOn(p.name) : NTEXT.streamOff(p.name))
  } catch (e) { toast(e.message, 'bad'); await loadNearby() }
  drawNearby()
}
function askUnpair (p) {
  const both = R.list.some(x => x.pair === p.pid)
  confirmBox(NTEXT.removeAsk(p.name), [h('p', {}, both ? NTEXT.removeBoth : NTEXT.removeBody)], [{ label: 'remove', danger: true, run: () => afterNearby(engine.nearby.unpair(p.pid, both)).then(() => both && loadRemotes()) }])
}

/* ---- what other Motes ask this one to download (js/wants.js decides and words) ---- */
// can: the bridge says that it can be asked (_wants); wait, fresh: as it said last; seen: how many of the fresh ones were
// shown here, for a page that may not tell the bridge; goTo: "see" was pressed, and the list is not drawn yet
// rows: the list's elements by request; list: what holds them; movedAt: when a button last moved; keeping: hashes being kept
const W = { can: false, wait: 0, fresh: 0, data: null, at: 0, loading: null, seen: 0, goTo: false, reads: newest(() => engine.wants.get()), rows: new Map(), list: null, note: null, none: null, movedAt: -Infinity, keeping: new Set() }
const ownPage = () => gateHere()?.editable === true
const fetchRow = p => pairFetchRow(p, { own: ownPage() })

/* ---- linked Motes that keep in step (js/instep.js decides and words) ---- */
// none: this bridge has nothing of it; turn: changes go one after the other, so that the last answer is the last press
const Y = { data: null, none: false, at: 0, loading: null, turn: Promise.resolve(), sig: '', reads: newest(() => engine.instep.get()) }
const onLibraries = () => { const r = pageRoute(); return r.view === 'bridges' && r.tab === 'libraries' }
function loadSteps () {
  Y.at = Date.now()
  Y.loading ||= Y.reads.load().then(j => { Y.data = checkSync(j); Y.none = !Y.data; hearRemoved() }, e => { if (cannotStep(e.status)) { Y.data = null; Y.none = true } })
    .finally(() => { Y.loading = null; if (onLibraries() && $('#modal').hidden && Y.sig !== stepsSig()) showBridges({ quiet: true }) })
  return Y.loading
}
const stepsSig = () => JSON.stringify([Y.data && Y.data.devices.map(d => [d, linesOf(d)]), ownPage()])
function stepsPart () {
  Y.sig = stepsSig()
  if (!Y.data?.devices.length) return null
  const own = ownPage()
  return h('section', { class: 'dsec', id: 'steps' }, h('h2', {}, STEP_TEXT.title),
    h('p', { class: 'small' }, STEP_TEXT.intro, ' ', docsLink('more', 'motes', 'keep-in-step', 'step-more')),
    h('div', { class: 'steprows', data: { pad: 'no' } }, Y.data.devices.map(d => h('div', { class: 'steprow' },
      h('label', { class: 'opt' }, h('input', { type: 'checkbox', checked: d.on || null, disabled: !own || (d.isNew && !d.on) || null, data: { k: 'st:' + d.id }, onchange: ev => setStep(d, ev.target.checked) }), STEP_TEXT.box(d.name)),
      linesOf(d).map(t => h('p', { class: 'small' }, t)),
      d.removed > 0 && h('p', { class: 'small' }, STEP_TEXT.removed(d.removed), ' ', own && h('button', { class: 'link', type: 'button', data: { k: 'st-back:' + d.id }, onclick: () => stepBack(d) }, STEP_TEXT.back))))),
    h('p', { class: 'small' }, own ? STEP_TEXT.passes : STEP_TEXT.notHere))
}
const changeSteps = (ask, said) => { Y.turn = Y.turn.then(() => changeStep(ask, said)); return Y.turn }
async function changeStep (ask, said) {
  try { Y.data = checkSync(await Y.reads.after(ask())); hearRemoved(); if (said) toast(said) } catch (e) { toast(switchError(e.status ?? 0, e.message), 'bad'); await loadSteps() }
  if (onLibraries() && $('#modal').hidden) showBridges({ quiet: true })
}
const setStep = (d, on) => changeSteps(() => engine.instep.set(d.id, on), (on ? STEP_TEXT.started : STEP_TEXT.stopped)(d.name))
const stepBack = d => changeSteps(() => engine.instep.back(d.id)) // the line goes: that says it

// The message after a removal, wherever the page is. said: name -> the standing message. due: asked for while the page was hidden.
const BACK = { said: new Map(), due: false, waits: false }
/** The library says that something was removed, or was just read anew: ask what can be put back. */
async function lookBack () {
  if (engine.mode !== 'bridge' || Y.none || !linked(C.state)) return
  if (document.hidden) { BACK.due = true; return }
  if (BACK.waits) return
  BACK.waits = true
  await Y.loading // an answer under way may be from before the removal
  BACK.waits = false
  loadSteps()
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && BACK.due) { BACK.due = false; lookBack() } })
function hearRemoved () {
  if (!Y.data) return
  if (document.hidden) { BACK.due = true; return } // another tab may be looked at: this one keeps nothing as said
  let seen = null
  try { seen = localStorage.getItem(SEEN_KEY) } catch { /* then only what rises while this page is open */ }
  const news = removalNews(Y.data.devices, checkSeen(seen), new Map([...BACK.said].map(([name, m]) => [name, m.n])))
  try { if (Y.data.devices.length) localStorage.setItem(SEEN_KEY, JSON.stringify(news.seen)); else localStorage.removeItem(SEEN_KEY) } catch { /* full: said again after a reload */ }
  for (const [name, m] of BACK.said) if (!news.says.some(s => s.name === name)) { m.el.remove(); BACK.said.delete(name) }
  for (const s of news.says) sayRemoved(s)
}
function sayRemoved ({ name, n, ids, text, button }) {
  let m = BACK.said.get(name)
  if (m) { // in place: a focus on its button stays there
    Object.assign(m, { n, ids })
    m.el.firstChild.nodeValue = text
    const b = m.el.querySelector('button.link'); if (b) b.textContent = button
    return
  }
  m = { n, ids }
  const drop = () => BACK.said.delete(name)
  const run = () => { drop(); for (const id of m.ids) stepBack({ id }) }
  m.el = toast(text, '', { stay: true, closed: drop, ...(ownPage() && { label: button, run }) })
  m.el.classList.add('over') // style.css: not over a film
  BACK.said.set(name, m)
}

const onSharing = () => { const r = pageRoute(); return r.view === 'bridges' && r.tab === 'sharing' }

engine.onWants(v => {
  const c = countsOf(v)
  if (W.can === !!c && (!c || (c.wait === W.wait && c.new === W.fresh))) return
  W.can = !!c; W.wait = c?.wait || 0; W.fresh = c?.new || 0
  if (W.fresh < W.seen) W.seen = 0
  W.reads.changed()
  if (c && (W.wait || W.fresh || W.data)) return loadWants()
  if (!c) { W.data = null; W.rows.clear(); W.list = null }
  drawNearby()
})
// what may be pressed hangs on the gate, which can be heard after the requests are
engine.onGate(() => { if (W.can) drawWants(); if (Y.data && onLibraries() && $('#modal').hidden && Y.sig !== stepsSig()) showBridges({ quiet: true }); if (UC.read) showMote({ quiet: true }) })
function loadWants () {
  W.at = Date.now()
  W.loading ||= W.reads.load().then(j => { W.data = checkWants(j) }, () => {}).finally(() => { W.loading = null; drawWants() })
  return W.loading
}
function drawWants () {
  drawAsk()
  if (!onSharing() || !C.state || !$('#modal').hidden) return
  const box = document.getElementById('asked-list')
  if (!box) { if (askedPart()) showBridges({ quiet: true }); return }
  const had = box.contains(document.activeElement) ? document.activeElement : null
  const kids = askedRows()
  if (kids.length !== box.children.length || kids.some((k, i) => box.children[i] !== k)) box.replaceChildren(...kids)
  // the same button of the same request, else the section: never another one's
  if (had && document.activeElement !== had) (box.querySelector(`[data-k="${CSS.escape(had.dataset.k || '')}"]`) || box.parentElement).focus({ preventScroll: true })
  lookedAt()
}
// The list is on the screen: its notice goes, everywhere if this page may say so to the bridge.
function lookedAt () {
  const n = W.data?.new || 0
  if (document.hidden || n <= W.seen) return
  W.seen = n
  if (ownPage()) changeWants(engine.wants.seen()); else drawAsk()
}
async function changeWants (p, said = '') {
  try { W.data = checkWants(await W.reads.after(p)); if (said) toast(said) } catch (e) { toast(changeError(e.status ?? 0, e.message), 'bad'); await loadWants() }
  drawWants()
}

// Under a connected device: may it ask this Mote to download, and what that means.
function mayPart (p, streams) {
  const m = W.can ? fetchRow(p) : null
  if (!m && !streams) return null
  const tick = (k, box, change) => h('label', { class: 'opt' },
    h('input', { type: 'checkbox', checked: box.on || null, disabled: m.locked || null, data: { k: k + p.pid }, 'aria-label': `${box.label}: ${p.name}`, onchange: ev => setMay(p, change(ev.target.checked)) }), box.label)
  return h('div', { class: 'pfetch', data: { pad: 'no' } },
    streams,
    m && tick('pf:', m.box, fetch => ({ fetch })),
    m?.more && h('div', { class: 'pmore' },
      h('p', { class: 'small' }, m.line),
      tick('pa:', m.more.ask, fetchAsk => ({ fetchAsk })),
      h('label', { class: 'field proom' }, h('span', {}, m.more.room.label),
        h('select', { data: { k: 'pq:' + p.pid }, disabled: m.locked || null, 'aria-label': `${m.more.room.label}: ${p.name}`, onchange: ev => setMay(p, { fetchRoom: ev.target.value ? Number(ev.target.value) : null }) },
          m.more.room.choices.map(c => h('option', { value: c.value, selected: c.value === m.more.room.value || null }, c.label))))))
}
async function setMay (p, change) {
  try {
    N.data = checkNearby(await N.reads.after(engine.nearby.may(p.pid, change)))
    if ('fetch' in change) { toast((change.fetch ? WANT_TEXT.allowed : WANT_TEXT.stopped)(p.name)); W.reads.changed(); loadWants() }
  } catch (e) { toast(mayError(e.status ?? 0, e.message), 'bad'); await loadNearby() }
  if (onSharing() && $('#modal').hidden) showBridges({ quiet: true })
}

function askedPart () {
  if (!W.can) return null
  if (!W.data && Date.now() - W.at >= 3000) loadWants()
  if (!W.data?.rows.length && !W.data?.left.length && !N.data?.pairs.some(p => p.fetch)) return null
  requestAnimationFrame(() => {
    lookedAt()
    const at = W.goTo && document.getElementById('asked')
    if (at) { W.goTo = false; at.scrollIntoView({ block: 'start' }); at.focus({ preventScroll: true }) }
  })
  return h('section', { class: 'dsec', id: 'asked', tabindex: '-1', 'aria-label': WANT_TEXT.title }, h('h2', {}, WANT_TEXT.title), h('div', { id: 'asked-list' }, askedRows()))
}
function wantItems () {
  const { rows = [], left = [] } = W.data || {}
  const own = ownPage()
  return [
    ...rows.map(l => {
      const { words, press } = wantWords(l, { closed: gateClosed() })
      return { id: l.rid, name: nameWords(l), line: whenLine(l, words), done: l.state === 'fetching' && l.total ? l.done / l.total : null, acts: press.filter(k => own || k === 'play' || k === 'keep') }
    }),
    ...left.map(x => ({ id: x.hash, name: x.name, line: `${WANT_TEXT.left} · ${fmtBytes(x.bytes)}`, done: null, acts: own ? ['remove'] : [] }))
  ]
}
// A row stays the same element while its request is there, and only what differs is written into it
function wantRow (it) {
  let r = W.rows.get(it.id)
  if (!r) {
    r = { name: h('span', { class: 'rt' }), line: h('span', {}), meter: h('div', { class: 'meter nowmeter', role: 'presentation' }, h('i', {})), ract: h('div', { class: 'ract', data: { pad: 'no' } }), sig: null }
    r.main = h('div', { class: 'rmain' }, r.name, h('div', { class: 'rs' }, r.line))
    r.el = h('div', { class: 'row want', data: { id: it.id } }, r.main)
    W.rows.set(it.id, r)
  }
  if (r.name.textContent !== it.name) r.name.textContent = it.name
  if (r.line.textContent !== it.line) r.line.textContent = it.line
  if (it.done == null) r.meter.remove()
  else {
    r.meter.firstChild.style.width = (it.done * 100).toFixed(1) + '%'
    if (r.meter.parentNode !== r.main) r.main.append(r.meter)
  }
  const sig = JSON.stringify([it.name, it.acts])
  if (sig !== r.sig) {
    r.sig = sig
    r.ract.replaceChildren(...it.acts.map(k => h('button', { class: k === 'remove' ? 'link danger' : 'btn sm' + (k === 'allow' ? '' : ' sec'), type: 'button', data: { k: `w-${k}:${it.id}` }, 'aria-label': `${k}: ${it.name}`, onclick: () => pressWant(it.id, k) }, k)))
    if (it.acts.length) r.el.append(r.ract); else r.ract.remove()
  }
  r.acts = it.acts.join()
  return r.el
}
function askedRows () {
  const items = wantItems()
  W.note ||= h('p', { class: 'small' }, WANT_TEXT.elsewhere)
  W.none ||= h('p', { class: 'quietline' }, WANT_TEXT.none)
  if (!items.length) { W.rows.clear(); W.list = null; return [W.none] }
  const list = W.list ||= h('div', { class: 'list' })
  const was = [...list.children].map(el => [el.dataset.id, W.rows.get(el.dataset.id)?.acts])
  if (rowsMoved(was, items.map(it => [it.id, it.acts.join()]))) W.movedAt = performance.now()
  const els = items.map(wantRow)
  for (const el of [...list.children]) if (!els.includes(el)) { W.rows.delete(el.dataset.id); el.remove() }
  els.forEach((el, i) => { if (list.children[i] !== el) list.insertBefore(el, list.children[i] || null) })
  return ownPage() ? [list] : [W.note, list]
}
// The request is looked up at the press: what it has come to by now is what is acted on
function pressWant (id, k) {
  if (!pressOk(W.movedAt, performance.now())) return // as on the card: it may have been meant for the button that was there
  const l = W.data?.rows.find(x => x.rid === id)
  if (l) return wantAct(l, k)
  const x = W.data?.left.find(x => x.hash === id)
  if (x) removeWant(x.hash, x.name, x.bytes)
}
const removeWant = (id, name, bytes) => !bytes ? changeWants(engine.wants.remove(id), WANT_TEXT.removed)
  : confirmBox(`remove ${name}?`, [h('p', {}, `${fmtBytes(bytes)} go from this Mote’s cache.`)], [{ label: 'remove', danger: true, padNo: true, run: () => changeWants(engine.wants.remove(id, true), WANT_TEXT.removed) }])
async function wantAct (l, k) {
  if (k === 'remove') return removeWant(l.rid, nameWords(l), goesWith(l))
  if (k === 'no' || k === 'allow') return changeWants(engine.wants.answer(l.rid, k === 'allow'))
  // kept or played it is the owner's: it goes into the library, as anything he opens
  const own = () => { if (!lib.has(l.hash)) lib.upsert(l.hash, { n: l.name || l.said }) }
  if (k === 'play') { own(); location.hash = href.torrent(l.hash); return }
  if (W.keeping.has(l.hash)) return
  W.keeping.add(l.hash)
  try {
    // which files were asked for is read now; without that nothing is kept, and never the whole torrent
    const read = await readState()
    const idxs = read ? askedFiles(cacheTorrent(l.hash)?.files) : []
    if (!idxs.length) return toast(read ? WANT_TEXT.noneAsked : WANT_TEXT.notRead, 'bad')
    own()
    await setModes(l.hash, idxs, 'keep')
    W.reads.changed(); loadWants()
  } finally { W.keeping.delete(l.hash) }
}

// The question of a device whose owner wants to be asked each time, and the notice that something began.
function drawWant (q) {
  askCard('want' + JSON.stringify(q), 'w' + q.rid, `${q.title}. ${q.said}. ${q.size}`, WANT_TEXT.region, press => [
    h('p', { class: 'askt' }, q.title, q.more && h('span', { class: 'askn' }, q.more)),
    h('p', { class: 'askc' }, h('span', {}, [q.said, q.size].filter(Boolean).join(' · '), q.later && [h('br'), q.later])),
    h('div', { class: 'askacts' },
      q.buttons.map(k => h('button', { class: 'btn' + (k === 'no' ? ' sec' : ''), type: 'button', data: { k: 'want-' + k }, 'aria-label': `${k}: ${q.said}`, onclick: press(() => changeWants(engine.wants.answer(q.rid, k === 'allow'))) }, k)),
      q.more && h('button', { class: 'link', type: 'button', data: { k: 'want-see' }, onclick: seeWants }, WANT_TEXT.see))])
}
function drawBegan (n) {
  askCard('began' + JSON.stringify(n), 'began', `${n.title}. ${n.text}`, WANT_TEXT.region, () => [
    h('p', { class: 'askt' }, n.title),
    h('div', { class: 'askacts' }, h('span', { class: 'small' }, n.text), h('button', { class: 'btn sec sm', type: 'button', data: { k: 'want-see' }, onclick: seeWants }, WANT_TEXT.see))], true)
}
function seeWants () {
  W.goTo = true
  if (onSharing()) return showBridges({ quiet: true })
  location.hash = href.devices('sharing')
}

// The question itself, over any view, the theater and any dialog: a child of the body, since inside the
// theater it would lie under a dialog. It never takes the focus and never pauses anything; Tab reaches
// it from a dialog and from the theater (ui.js trapFocus).
const placeAsk = () => { askbar.classList.toggle('over', !theater.hidden); drawAsk() }
function askedFocus () {
  const to = afterAskFocus({ dialog: !!$('#modal .dlg'), remote: !rlayer.hidden, theater: !theater.hidden })
  ;({ dialog: $('#modal .dlg'), theater, remote: rlayer, view })[to].focus({ preventScroll: true })
}
function drawAsk () {
  const p = promptOf(N.data, { fullscreen: !!document.fullscreenElement })
  const film = !theater.hidden; const fullscreen = !!document.fullscreenElement
  const q = !p && W.can && questionOf(W.data, { fullscreen, own: ownPage(), closed: !!gateClosed() })
  if (q) return drawWant(q)
  // a new device's notice waits for a question, and for a film: it stays until it is answered, so it must not lie over one
  // what this page is about to say itself needs no notice
  if (!p && theater.hidden) { const n = newPairNotice(N.data && { pairs: N.data.pairs.filter(x => x.via || !(CN.claiming || CN.shown === x.pid)) }); if (n) return drawNewPair(n) }
  const began = !p && W.can && noticeOf(W.data, { fullscreen, film, seen: W.seen })
  if (began) return drawBegan(began)
  const sig = JSON.stringify(p)
  if (sig === N.prompt) return
  N.prompt = sig
  if (p?.rid !== N.rid) {
    N.rid = p?.rid ?? null; N.shownAt = performance.now(); N.typed = N.ticked = N.remotes = null
    // which of the earlier yeses still stand (returning): read for this card, and it is drawn anew
    if (p?.typed) freshRemotes().then(list => { if (list && N.rid === p.rid) { N.remotes = list; if (!N.boxed?.touched) N.boxed = null; N.prompt = ''; drawAsk() } })
    if (p?.typed && !BR.info) loadBridgeInfo().then(() => { N.prompt = ''; drawAsk() }, () => {}) // what the tick turns on is said
  }
  $('#asksay').textContent = p ? `${p.title}. ${p.typed ? p.check : `Code ${[...p.code].join(' ')}.`}` : ''
  const had = askbar.querySelector('.askcard')
  const fk = had?.contains(document.activeElement) ? document.activeElement.dataset.k : null
  had?.remove()
  if (!p) { if (fk) askedFocus(); return }
  const say = (allow, block) => () => answerAsk(p, allow, block)
  const back = p.typed ? returning(p, CN.back, Date.now(), N.data?.out, N.remotes) : null
  if (N.boxed?.rid !== p.rid) N.boxed = { rid: p.rid, on: back ? back.tick : true } // as the owner left it when asking
  // data-pad="no": letting another bridge in is the owner's own press, never a remote's
  askbar.append(h('div', { class: 'askcard', role: 'group', 'aria-label': NTEXT.region, data: { pad: 'no' } },
    h('p', { class: 'askt' }, p.title, p.count && h('span', { class: 'askn' }, p.count)),
    h('p', { class: 'askc' }, !p.typed ? [h('span', { class: 'askcode' }, p.code), h('span', {}, h('span', { class: 'mono addr' }, p.ip), h('br'), p.check)] : h('span', {}, back && [(back.tick ? CTEXT.returns : CTEXT.returnsList)(p.name), h('br')], p.check, h('br'), h('span', { class: 'mono addr' }, p.ip))),
    p.typed && digitsBox(p),
    p.clash && h('p', { class: 'notice' }, p.clash),
    p.stream && !p.typed && h('label', { class: 'opt askstream' },
      h('input', { type: 'checkbox', checked: N.ticked === p.rid || null, data: { k: 'ask-stream' }, onchange: ev => { N.ticked = ev.target.checked ? p.rid : null } }),
      h('span', {}, p.ask, h('small', {}, NTEXT.streamMore))),
    p.stream && p.typed && h('label', { class: 'opt askstream' },
      h('input', { type: 'checkbox', checked: N.boxed.on || null, data: { k: 'ask-stream' }, onchange: ev => { N.boxed = { rid: p.rid, on: ev.target.checked, touched: true } } }),
      h('span', {}, NTEXT.streamBox, h('small', {}, NTEXT.streamNote, !back && ' ' + NTEXT.streamBack, !back && turnsOn({ tick: true, plays: playFacts() }) && ' ' + CTEXT.turnsOn))),
    h('div', { class: 'askacts' },
      !p.typed && h('button', { class: 'btn', type: 'button', data: { k: 'ask-yes' }, 'aria-label': 'Allow ' + p.name, onclick: say(true, false) }, 'allow'),
      h('button', { class: 'btn sec', type: 'button', data: { k: 'ask-no' }, 'aria-label': 'Deny ' + p.name, onclick: say(false, false) }, 'deny'),
      h('button', { class: 'link', type: 'button', data: { k: 'ask-never' }, 'aria-label': 'Always deny ' + p.name, onclick: say(false, true) }, 'always deny')),
    p.held && stopAsksLine()))
  if (fk) askbar.querySelector(`[data-k="${fk}"]`)?.focus({ preventScroll: true })
}
// The digits the other device shows. Typing the fourth is the yes: nothing else is pressed (nearby.js typeDigits).
function digitsBox (p) {
  const cells = [0, 1, 2, 3].map(() => h('i', { 'aria-hidden': 'true' }))
  const said = h('p', { class: 'small digsaid', id: 'ask-said', role: 'status' })
  const input = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', spellcheck: 'false', 'aria-label': NTEXT.digits, 'aria-describedby': 'ask-said', data: { k: 'ask-digits', pad: 'no' } })
  const paint = () => {
    const v = N.typed?.rid === p.rid ? N.typed : { value: '', wrong: 0 }
    if (input.value !== v.value) input.value = v.value
    cells.forEach((c, i) => { c.textContent = v.value[i] || ''; c.classList.toggle('cur', i === v.value.length) })
    said.textContent = v.wrong && v.wrong < TRIES ? NTEXT.notIt(TRIES - v.wrong) : ''
  }
  input.addEventListener('input', async () => {
    if (N.answering) return paint()
    N.typed = typeDigits(N.typed, p, input.value, pressOk(N.shownAt, performance.now()))
    paint()
    const { act } = N.typed
    if (act !== 'yes' && act !== 'no') return
    await answerAsk(p, act === 'yes', false, act === 'no')
    if (N.typed?.rid === p.rid) N.typed = { ...N.typed, value: '' } // not answered: typed again
    paint()
  })
  paint()
  return [h('div', { class: 'digits' }, input, cells), said]
}
async function answerAsk (p, allow, block, wrong = false) {
  if (N.answering || !pressOk(N.shownAt, performance.now())) return
  N.answering = true
  let both = false
  try {
    const stream = !!p.stream && (p.typed ? N.boxed?.rid === p.rid && N.boxed.on : N.ticked === p.rid)
    const out = N.data?.out
    N.data = checkNearby(await N.reads.after(engine.nearby.answer(answerBody(p.rid, allow, block, stream, N.data?.lends))))
    toast(allow ? NTEXT.allowedToast(p.name) : block ? NTEXT.blockedToast(p.name) : wrong ? NTEXT.threeWrong : NTEXT.denied)
    drawNearby()
    // the other way round is asked for once: never in return for what this Mote asked itself
    const back = p.typed && returning(p, CN.back, Date.now(), out, await freshRemotes())
    // after a no it may ask again, and its box then stands as before
    if (back && allow) CN.back = CN.back.filter(a => a.ip !== p.ip)
    if (back) { for (const o of [CN.screen, CN.owed]) if (o) o.asks = [] }
    both = allow && stream && p.typed && !back
  } catch (e) { toast(answerError(e.status ?? 0, e.message), 'bad'); await loadNearby() }
  N.answering = false
  if (both) otherWay(p)
}

/* ---- connect a device (js/connect.js decides and words): the screen with the code, the device that opens it, the answer ---- */
// Nothing here is a remote's or a plugin's to press: data-pad="no", and no plugin call leads here.
// screen: the open one; asks: what was asked for by name from there, by the ask's id; back: who let this one in just now; claiming: this page opens a code; shown: the pair its answer is about
const CN = { owed: null, screen: null, opening: false, asks: new Map(), back: [], claiming: false, shown: null }
const knowsConnect = () => isPin(R.share?.pin) && !!N.data?.timed
const freshRemotes = () => engine.remotes.list().catch(() => null)
const playFacts = () => ({ available: motesAvailable(BR.info), on: BR.info?.settings?.fromMotes ?? null, locked: !!BR.info?.locked?.includes?.('fromMotes') })
// "play from your other Motes" goes on where the screen said so. -> did this turn it on?
async function playHere (tick) {
  if (!BR.info) await loadBridgeInfo().catch(() => {})
  if (!turnsOn({ tick, plays: playFacts() })) return false
  try { BR.info = await engine.saveBridgeSettings({ fromMotes: true }); healthInfo(BR.info); return true } catch { toast(LTEXT.unsaved, 'bad'); return false }
}
const shareOff = () => R.shares.after(engine.share.set(shareChange(false))).then(s => { R.share = s }, () => {}) // it stays on, with nobody new who could use it
const connectLive = c => CN.screen === c && c.body.isConnected
// Who can read the list, read anew before sharing goes on, and before it goes off again: another tab may have changed it. A read
// that failed is no answer. -> { share, near }: which one was read
async function readLists () {
  const [share, near] = await Promise.all([
    R.shares.load().then(s => { R.share = s; R.readAt = R.shareAt = Date.now(); R.used.seen(playsOf(s), Date.now()); return true }, () => false),
    N.reads.load().then(j => { N.data = checkNearby(j); return !!N.data }, () => false)])
  return { share, near }
}
// The links and codes there are and the uses ticked here, for `untouched`; own: codes that this page made and that do not count.
const sharedNow = (own = []) => ({ ids: [...(R.share?.links || []), ...playsNow()].map(x => x.id).filter(id => !own.includes(id)), uses: usesAsked().on })
// Sharing that this page turned on goes off again, unless the owner made something of it since `was`. A bridge that does not
// say how it stands is asked again (settleOwed).
async function takeBack (was, own = []) {
  const pids = (N.data?.pairs || []).map(p => p.pid)
  if (!(await readLists()).share) { CN.owed = { was: pids, asks: [], until: 0, now: was, own }; return }
  if (shareState(R.share) !== 'off' && untouched(was, sharedNow(own))) await shareOff()
}
function openScreen (c) {
  CN.screen = c
  c.close = modal(h('h3', {}, CTEXT.title), c.body)
  const dlg = $('#modal').firstElementChild
  dlg.classList.add('connects')
  dlg.addEventListener('closed', () => endConnect(c))
}

// The press on "connect a device": what it opens is said on the screen, and closing it takes that back (undoConnect).
async function askConnect () {
  if (CN.screen || CN.opening || engine.mode !== 'bridge') return
  if (!knowsConnect()) { CN.opening = true; await Promise.all([loadShare({ changed: true }), nearbyOn() && loadNearby()]); CN.opening = false }
  if (!$('#modal').hidden) return
  // a bridge before 0.11: the two places where each is connected, as before
  if (!knowsConnect()) {
    const go = tab => () => { location.hash = href.devices(tab) }
    return confirmBox(UTEXT.connect, [h('p', {}, UTEXT.connectAsk), h('p', { class: 'small' }, docsLink(CTEXT.help, 'connect', undefined, 'cn-help'))], [
      { label: UTEXT.connectMote, padNo: true, run: go('sharing') }, { label: UTEXT.connectPad, padNo: true, run: go('remotes') }])
  }
  const c = { body: h('div', { data: { pad: 'no' } }, h('p', { role: 'status' }, CTEXT.starting)), tick: true, motes: 'none', code: null, pad: null, turned: false, was: [], now: null, own: [], back: '', copied: false, used: false, over: false, busy: true, agreed: '', unread: false, asks: [], note: '', trouble: '', until: 0, readAt: 0, ask: null, sig: '', timer: 0, close: null }
  openScreen(c)
  N.opened = Date.now(); N.last = N.searches = 0; N.off = false
  await Promise.all([loadBridgeInfo().catch(() => {}), loadRemotes()])
  if (CN.owed) { const { was, asks, now, own } = CN.owed; Object.assign(c, { turned: true, was, asks, now, own }); CN.owed.told?.remove(); CN.owed = null } // what an earlier screen still has to take back
  await openConnect(c)
}
const inDlg = (el, k) => el.querySelector(`[data-k="${CSS.escape(k)}"]:not([disabled])`)
async function openConnect (c) {
  c.busy = true; c.over = false; c.trouble = c.note = ''
  // a list that cannot be read turns nothing on: who else would get in is not known
  const read = await readLists()
  c.unread = !read.share || !read.near
  if (c.unread) { c.busy = false; return connectLive(c) ? drawConnect(c) : endConnect(c) }
  c.motes = motesHere({ lan: overLan(location), share: R.share, nearby: N.data })
  const p = openPlan({ motes: c.motes, share: R.share, nearby: N.data, info: BR.info, remote: padOk() && usesAsked().on.includes('remote') })
  // earlier links and Motes would be let in again: that is said before it happens, and only then is there a question
  // agreed: the sentence that was pressed; another one by now is said again
  const back = p.share ? comesBack(R.share, N.data) : ''
  c.back = back === c.agreed ? '' : back
  if (c.back) { c.busy = false; return connectLive(c) ? drawConnect(c) : endConnect(c) }
  if (connectLive(c) && p.share) {
    c.was = (N.data?.pairs || []).map(x => x.pid); c.now = sharedNow(c.own)
    try { R.share = await R.shares.after(engine.share.set(p.share)); c.turned = true } catch (e) { c.trouble = e.message; c.turned = !!e.late }
  }
  if (connectLive(c) && p.here) try { N.data = checkNearby(await N.reads.after(engine.nearby.set(p.here))) } catch { /* the line about finding it says so */ }
  if (connectLive(c) && p.meet) try { BR.info = await engine.saveBridgeSettings(p.meet); await meetSaved(BR.info) } catch { /* the code works without it, at home most often */ }
  if (connectLive(c) && c.motes === 'yes' && !c.trouble) await connectCode(c)
  if (connectLive(c) && padOk()) await connectPad(c)
  c.busy = false; c.until = Date.now() + CLAIM_MS
  if (!connectLive(c)) return endConnect(c) // closed meanwhile
  drawConnect(c)
  clearInterval(c.timer); c.timer = setInterval(() => connectTick(c), 1000)
}
// A code for the tick as it stands: another tick is another code, and the one before is over.
async function connectCode (c) {
  if (c.code && !await endCode(c.code)) { c.note = CTEXT.notEnded; return false }
  c.code = null; c.note = ''
  const was = R.share
  try { R.share = await R.shares.after(engine.share.newLink({ play: true, stream: c.tick })); R.shareAt = R.readAt = Date.now() } catch (e) {
    if (e.late) await loadShare({ changed: true }) // it may have been made all the same
    else c.trouble = e.status === 409 ? CTEXT.full : e.message
  }
  const made = madeNow(was, R.share)
  if (!made && !c.trouble) c.trouble = CTEXT.noCode
  c.code = made && { id: made.id, key: made.key, pin: R.share.pin } // key and pin of one answer
  if (made) c.own.push(made.id)
  return true
}
// -> is it over? 404: it was already.
const endCode = code => R.shares.after(engine.share.revoke(code.id)).then(s => { R.share = s; return true }, e => e.status === 404)
async function connectPad (c) {
  const pad = newPad(); const hint = await meetHint()
  const next = await padUpdate(r => addPad(r || newHost(), pad, Date.now()))
  if (!next) return
  c.pad = { room: next.room, ...pad, h: hint || '' }
  padHostSync()
  PAD.waitClose = () => { PAD.waitClose = null; c.close() }
}
// Closed, used or over: the remote's half is dropped unless a phone took it, and the code ends unless its link is on its way.
async function endConnect (c) {
  if (CN.screen === c) { CN.screen = null; PAD.waitClose = null }
  clearInterval(c.timer)
  if (c.busy || c.second) return // openConnect comes back here once it is done; the second step opened nothing
  const { pad, code } = c; c.pad = c.code = null
  if (pad) await dropConnectPad(pad)
  const read = await readLists()
  const back = undoConnect({ turned: c.turned, copied: c.copied, over: c.over, nearby: read.near ? N.data : null, was: c.was, mine: c.asks })
  // a code that was used is a device: revoking it would send that one away
  if (back.code && code && playsNow().find(p => p.id === code.id)?.row.state === 'open' && !await endCode(code)) toast(CTEXT.notEnded, 'bad')
  if (back.share && !c.used && !CN.screen) { c.turned = false; await takeBack(c.now, c.own) }
  if (back.later && !c.used && !CN.screen) {
    CN.owed = { was: c.was, asks: c.asks, until: Date.now() + RETURN_MS, now: c.now, own: c.own }
    if (read.near && N.data.asking.length) CN.owed.told = toast(CTEXT.putOff, '', { stay: true })
  }
  if (['bridges', 'mote'].includes(pageRoute().view)) { await loadShare({ changed: true }); if (pageRoute().view === 'mote') showMote({ quiet: true }); else showBridges({ quiet: true }) }
}
// Somebody asked when the screen closed: sharing goes off again once that is denied or gone. Not when the owner has made
// something of it meanwhile: a link, a code, a use ticked in this browser. Two limits: sharing turned off and on again by another
// tab is not noticed, nor a use ticked in another browser. Kept by this page only: a reload leaves sharing on.
let settling = false
async function settleOwed () {
  const o = CN.owed
  if (!o || settling || CN.screen || CN.opening || CN.claiming) return
  const left = Date.now() < o.until
  const back = () => undoConnect({ turned: true, copied: false, nearby: N.data, was: o.was, mine: left ? o.asks : [] })
  if (back().later) return
  settling = true
  const read = await readLists()
  settling = false
  if (!read.share || !read.near || CN.owed !== o || CN.screen || back().later) return // looked at again with the next read
  CN.owed = null; o.told?.remove()
  if (back().share && shareState(R.share) !== 'off' && untouched(o.now, sharedNow(o.own))) await shareOff()
}
async function dropConnectPad (pad) {
  await padUpdate(r => r?.pads.some(p => p.id === pad.id && !p.inst) ? dropPad(r, pad.id) : null)
  padHostSync()
}
const codeNow = c => c.code && playsNow().find(x => x.id === c.code.id)
const connectOver = c => c.code ? codeNow(c)?.row.state !== 'open' : Date.now() >= c.until
function connectTick (c) {
  if (!connectLive(c)) return clearInterval(c.timer)
  if (document.hidden) return
  const now = Date.now()
  if (c.code && N.data?.pairs.some(p => p.via === c.code.id)) { c.used = true; c.close(); return } // its notice comes up, and asks whose it is
  if (now - c.readAt >= 3000) { c.readAt = now; if (c.code) loadShare({ changed: true }); if (nearbyOn()) loadNearby() }
  if (c.motes === 'yes' && nearbyOn() && !c.over && !c.ask && searchDue({ now, opened: N.opened, last: N.last, visible: true, busy: N.busy, off: N.off })) searchNearby()
  if (!c.over && !c.busy && connectOver(c)) { c.over = true; if (c.pad) dropConnectPad(c.pad); c.pad = null }
  drawConnect(c)
}
function connectLeft (c) {
  const p = codeNow(c)
  return `Works for one device, once · ${leftWords(p ? p.left - sinceRead(R.readAt, Date.now()) : Math.floor((c.until - Date.now()) / 1000))}`
}
function connectUrl (c) {
  if (c.over) return null
  const base = linkBase(location, R.share?.site || C.state?.site)
  const both = c.code && connectLink(base, { share: { ...R.share, pin: c.code.pin }, key: c.code.key, pair: c.pad, name: N.data?.name }, l => !!encodeQr(l))
  return both || (c.pad ? pairLink(remoteBase(base), c.pad) : null)
}
// Drawn anew only when something but the time changed, so that no button is replaced under a press.
function drawConnect (c) {
  if (!connectLive(c) || c.busy) return
  const out = c.ask && N.data?.out.find(o => o.id === c.ask.id)
  const rows = c.motes === 'yes' && nearbyOn() ? nearbyModel().filter(x => !x.linked && (x.state === 'known' || x.act === 'ask')) : []
  const url = c.second ? null : connectUrl(c)
  const visible = !!N.data?.visible && !!N.data.allowed
  const sig = JSON.stringify([c.ask, c.missed, c.again, out && { ...out, left: 0 }, rows, url, c.over, c.trouble, c.tick, c.motes, visible, N.data?.asks, N.starting, playFacts(), c.back, c.note, c.unread])
  const left = c.body.querySelector('.codeleft')
  if (left) setText(left, connectLeft(c))
  if (sig === c.sig) return
  c.sig = sig
  const had = c.body.contains(document.activeElement); const fk = had ? document.activeElement.dataset.k : null
  c.body.replaceChildren(...[c.ask ? askingParts(c, out) : c.second ? missedParts(c) : codeParts(c, { url, rows, visible })].flat(4).filter(x => x || x === 0))
  if (had) (fk && inDlg(c.body, fk) || c.body.querySelector('button:not([disabled])'))?.focus({ preventScroll: true })
}
const small = (...kids) => h('p', { class: 'small' }, kids)
// a line that may be a step on another device (otherstep.js)
const asStep = t => typeof t === 'string' ? t : stepLine(t)
function codeParts (c, { url, rows, visible }) {
  if (c.back) {
    const go = h('button', { class: 'btn sm', type: 'button', disabled: true, data: { k: 'cn-show' }, onclick: () => { if (c.busy) return; go.disabled = true; c.agreed = c.back; openConnect(c) } }, CTEXT.show)
    setTimeout(() => { go.disabled = false }, 500) // not under the second press of a double one
    return [h('p', {}, c.back), h('div', { class: 'foot' }, h('span', {}), h('span', { class: 'acts' }, h('button', { class: 'btn sm sec', type: 'button', data: { k: 'cn-close' }, onclick: () => c.close() }, 'cancel'), go))]
  }
  const foot = (time, more) => h('div', { class: 'foot' }, h('span', time ? { class: 'codeleft' } : {}, time && connectLeft(c)), h('span', { class: 'acts' },
    h('button', { class: 'btn sm sec', type: 'button', data: { k: 'cn-close' }, onclick: () => c.close() }, 'close'), more))
  if (c.unread) return [h('p', { role: 'status' }, CTEXT.unread), foot(false, h('button', { class: 'btn sm', type: 'button', data: { k: 'cn-read' }, onclick: ev => { if (c.busy) return; ev.target.disabled = true; c.sig = ''; openConnect(c) } }, CTEXT.tryAgain))]
  const why = [c.trouble, { lan: CTEXT.lan, old: CTEXT.old, none: CTEXT.noShare }[c.motes], c.motes === 'yes' && c.code && !shareLink('', R.share, c.code.key) && CTEXT.noAddress].filter(Boolean)
  if (c.over) return [h('p', { role: 'status' }, CTEXT.over), foot(false, h('button', { class: 'btn sm', type: 'button', data: { k: 'cn-again' }, onclick: ev => { if (c.busy) return; ev.target.disabled = true; c.code = null; c.copied = false; c.sig = ''; openConnect(c) } }, CTEXT.again))]
  if (!url) return [h('p', {}, CTEXT.none), why.map(t => small(t)), foot(false)]
  const plays = !!c.code && !why.length
  const [before, copy, after] = CTEXT.noCamera
  const finds = CTEXT.finds(N.data?.name)
  return [
    h('div', { class: 'connect' }, qrPicture(encodeQr(url), 'qr cqr'), h('div', { class: 'how' },
      h('p', { class: 'lead' }, stepLine(CTEXT.scan)),
      small(before, h('button', { class: 'link', type: 'button', data: { k: 'cn-copy' }, onclick: () => { c.copied = true; copyText(url, CTEXT.copied) } }, copy), after),
      !plays && small(CTEXT.onlyRemote),
      why.map(t => small(t)),
      plays && (!N.data.asks
        ? small(CTEXT.noAsks, ' ', h('button', { class: 'link', type: 'button', data: { k: 'cn-asks' }, onclick: () => changeNearby({ asks: true }) }, CTEXT.takeAsks))
        : visible ? small(finds[0], h('b', {}, h('bdi', {}, finds[1])), finds[2], stepLine(CTEXT.findsStep)) : small(CTEXT.notFound)),
      plays && h('label', { class: 'opt playbox' },
        h('input', { type: 'checkbox', checked: c.tick || null, data: { k: 'cn-tick' }, 'aria-describedby': 'cn-note', onchange: ev => connectTicked(c, ev.target.checked) }),
        h('span', {}, CTEXT.box, h('small', { id: 'cn-note' }, c.tick ? CTEXT.boxOn : CTEXT.boxOff))),
      plays && c.note && h('p', { class: 'small', role: 'status' }, c.note),
      plays && !c.pad && small(CTEXT.remoteNo),
      small(docsLink(CTEXT.help, 'connect', undefined, 'cn-help')))),
    rows.length > 0 && [h('p', { class: 'small cfound' }, CTEXT.found), h('div', { class: 'list' }, rows.map(x => h('div', { class: 'row' },
      h('div', { class: 'ficon' }, h('span', { class: 'dot live', 'aria-hidden': 'true' })),
      h('div', { class: 'rmain' }, h('span', { class: 'rt' }, x.name), h('div', { class: 'rs' }, h('span', {}, [x.addr, x.state === 'known' ? CTEXT.known : x.text].filter(Boolean).join(' · '))), x.steps?.map(stepLine)),
      h('div', { class: 'ract' }, x.act === 'ask' && h('button', { class: 'btn sm', type: 'button', disabled: !!N.starting || null, data: { k: 'cn:' + x.bid }, 'aria-label': `Connect ${x.name} at ${x.addr}`, onclick: () => connectAsk(c, x) }, CTEXT.connect))))),
    turnsOn({ tick: true, plays: playFacts() }) && small(CTEXT.askTurnsOn)],
    foot(true)
  ]
}
async function connectTicked (c, on) {
  if (c.busy) return
  c.busy = true; c.tick = on
  for (const el of c.body.querySelectorAll('button, input')) if (el.dataset.k !== 'cn-close') el.disabled = true
  if (await connectCode(c)) c.copied = false; else { c.tick = !on; c.sig = '' } // the one before still works, with its own tick
  c.busy = false
  if (!connectLive(c)) return endConnect(c)
  drawConnect(c)
  inDlg(c.body, 'cn-tick')?.focus({ preventScroll: true })
}

/* the same network, no camera: the other one's name, and four digits */
const asked = bid => N.data?.out.find(e => e.bid === bid && e.state === 'wait')
async function connectAsk (c, x) {
  await askNearby(x.bid, x.name)
  const o = asked(x.bid)
  if (o) { CN.asks.set(o.id, { tick: c.tick }); c.asks = [...c.asks, o.id]; c.ask = { id: o.id, name: x.name } }
  drawConnect(c)
}
const said = w => h('p', { role: 'status' }, w.text, w.steps?.map(stepLine))
// What the one asking shows. second: the same the other way round, after its owner typed this one's digits.
function askingParts (c, o) {
  const { id, name } = c.ask
  const waits = o?.state === 'wait'
  const digits = [...(o?.code || '')].join(' ')
  return [
    c.second && h('p', {}, CTEXT.second(name)),
    waits && digits
      ? [h('p', { class: 'lead' }, stepLine(CTEXT.typeThis(name, o.addr.split(':')[0]))), h('p', { class: 'askcode' }, digits), !c.second && small(CTEXT.typeOld(name), stepLine(CTEXT.typeOldStep(name)))]
      : said(o ? outWords(o) : outWords({ state: 'gone', name })),
    h('div', { class: 'foot' }, h('span', {}, waits && CTEXT.waiting(name)), h('span', { class: 'acts' },
      h('button', { class: 'btn sm sec', type: 'button', data: { k: 'cn-stop' }, onclick: () => { if (waits) cancelAsk(id); c.ask = null; if (c.second) c.close(); else drawConnect(c) } }, waits ? 'cancel' : c.second ? 'close' : CTEXT.back),
      !waits && c.second && againButton(c)))
  ]
}
// The other one's owner typed the digits.
async function connectedBy (o, how) {
  CN.asks.delete(o.id)
  const ip = o.addr.split(':')[0]; const first = !how.second && how.tick
  if (!how.second) CN.back.push({ name: o.name, ip, at: Date.now(), tick: how.tick, rid: o.remote })
  await playHere(true) // the tick was about what this Mote gives
  R.last.delete(o.remote); R.listings.delete(o.remote); R.status.delete(o.remote)
  await refreshCache(); await loadRemotes()
  if (CN.screen?.ask?.id === o.id) CN.screen.close()
  if (!$('#modal').hidden || !theater.hidden) { toast(NTEXT.connected(o.name)); if (o.remote) askListing(o.remote); return }
  showAnswer({ name: o.name, rid: o.remote, pid: how.pid, ip, otherwise: first ? 'card' : null })
}
// The owner typed the digits of `p` here, with the box ticked: this Mote asks that one for the same. Where it cannot,
// that is said, with what is left to do and "try again": else the two stay linked one way and nobody knows.
async function otherWay (p) {
  const pid = N.data?.pairs.filter(x => x.ip === p.ip && x.name === p.name).sort((a, b) => b.made - a.made)[0]?.pid
  if (CN.screen) { CN.screen.used = true; CN.screen.close() }
  const got = await askBack(p, pid)
  if (!got) return
  if (!$('#modal').hidden || !theater.hidden) {
    if (got.ask) return toast(outWords(got.out).text, '', { stay: true })
    return toast([got.missed.text, got.missed.steps?.map(stepLine)], '', { stay: true, label: CTEXT.tryAgain, run: () => otherWay(p) })
  }
  const c = { body: h('div', { data: { pad: 'no' } }), ask: got.ask || null, missed: got.missed || null, again: false, p, pid, second: true, motes: 'none', sig: '' }
  openScreen(c)
  c.timer = setInterval(() => drawConnect(c), 1000)
  drawConnect(c)
}
// -> { ask, out } (asked, waiting), { missed: { text, steps } }, or null: there is nothing to say
async function askBack (p, pid) {
  await Promise.all([searchNearby(), loadRemotes()])
  const seek = seekOther(N.found, p, R.list, revokedIds())
  if (!seek) return null
  if (seek.missed) return N.off ? { missed: { text: `${CTEXT.oneDone(p.name)} ${NTEXT.off}` } } : seek
  const o = await askNearby(seek.ask.bid, seek.ask.name)
  if (o?.state === 'yes') return null
  if (o?.state !== 'wait') {
    const w = o && outWords(o)
    return { missed: w ? { ...w, text: `${CTEXT.oneDone(p.name)} ${w.text}` } : { text: CTEXT.unasked(p.name), steps: [] } }
  }
  CN.asks.set(o.id, { tick: true, second: true, pid })
  return { ask: { id: o.id, name: o.name }, out: o }
}
const againButton = c => h('button', { class: 'btn sm', type: 'button', disabled: c.again || null, data: { k: 'cn-retry' }, onclick: () => tryBack(c) }, CTEXT.tryAgain)
async function tryBack (c) {
  if (c.again) return
  c.again = true; drawConnect(c)
  const got = await askBack(c.p, c.pid)
  c.again = false
  if (CN.screen !== c) return
  if (!got) return c.close()
  c.ask = got.ask || null; c.missed = got.missed || null
  drawConnect(c)
}
function missedParts (c) {
  return [
    said(c.missed || outWords({ state: 'gone', name: c.p.name })),
    h('div', { class: 'foot' }, h('span', { role: 'status' }, c.again && NTEXT.looking), h('span', { class: 'acts' },
      h('button', { class: 'btn sm sec', type: 'button', data: { k: 'cn-stop' }, onclick: () => c.close() }, 'close'), againButton(c)))
  ]
}

/* the device that opens the link: one question, for the half it can take */
async function askConnectLink (link, how) {
  if (link.pair && ownRooms().includes(link.pair.room)) return toast([CTEXT.self, stepLine(CTEXT.selfStep)], 'bad')
  const bridge = engine.mode === 'bridge'
  const [read] = bridge ? await Promise.all([readLists(), loadBridgeInfo().catch(() => {})]) : [{}]
  const share = read.share ? R.share : null
  const remote = remoteAble(window)
  // read for a moment, or it waited for the bridge: never under a press meant for what is on the screen by now
  if (!linkMay({ connect: link }, how)) return
  const half = halfFor(link, { bridge, plays: !share || !!playsOf(share), lan: overLan(location), looking: LOOK.on, remote })
  if (half === 'mote') return askMote(link, share, !!link.pin && !(read.share && (read.near || !isPin(share.pin))))
  const copy = { label: 'copy link', quiet: true, run: () => copyText(linkOf(linkBase(location), link), BTEXT.linkCopied) }
  const pairNow = () => remoteWith({ pair: link.pair, sure: true })
  const asRemote = link.pair && remote && { label: CTEXT.asRemote, quiet: true, padNo: true, later: 500, run: pairNow }
  const setup = label => !HOST && { label, run: () => { keepLink({ connect: link }); bridgeHelp() } }
  const phone = ['ios', 'android'].includes(detectPlatform({ ua: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints }))
  const box = (body, ...buttons) => confirmBox(moteAsk({ name: link.name }).title, [body], buttons.filter(Boolean))
  if (half === 'lan') return box(h('p', {}, LTEXT.notOwn), asRemote)
  if (half === 'old') return box(h('p', {}, LTEXT.tooOld), asRemote, { label: 'the bridge’s page', run: () => { location.hash = href.bridge() } })
  if (half === 'none') return box(h('p', {}, remote ? BTEXT.needsBridge : PAD_TEXT.insecure), copy, !phone && setup('get the bridge'))
  if (half === 'wait') {
    const el = h('p', {}, h('span', { class: 'looking', role: 'status' }, lookText()), ' ', LOOK_TEXT.join)
    joinWaits = { l: { connect: link }, el }
    return box(el, copy, asRemote, setup('bridge setup'))
  }
  const android = phone && platform === 'android'
  const w = remoteAsk({ name: link.name, phone, android })
  confirmBox(w.title, [...w.lines.map(t => h('p', {}, t)), small(w.more)], [android ? copy : !phone && { ...setup('get the bridge'), quiet: true }, { label: 'pair', padNo: true, later: 500, run: pairNow }].filter(x => x?.label))
}
// unread: the lists of this device could not be read, so it offers one direction and turns nothing on for the other.
function askMote (link, share, unread = false) {
  const both = !unread && canBoth(link, share)
  let tick = both
  const body = h('div', { data: { pad: 'no' } })
  const facts = () => ({ name: link.name, at: [link.join.ip, link.join.alt].filter(Boolean).join(' or '), both, tick, plays: playFacts(), sharing: shareState(share) !== 'off', back: comesBack(share, N.data), unread })
  const draw = () => {
    const w = moteAsk(facts()); const had = body.contains(document.activeElement)
    body.replaceChildren(...[
      ...w.lines.map(t => h('p', {}, t)),
      w.box && h('label', { class: 'opt playbox' }, h('input', { type: 'checkbox', checked: tick || null, data: { k: 'cl-tick' }, 'aria-describedby': 'cl-note', onchange: ev => { tick = ev.target.checked; draw() } }), h('span', {}, w.box, h('small', { id: 'cl-note' }, w.boxNote))),
      ...w.small.map(t => small(t)), small(CTEXT.until)].filter(Boolean))
    if (had) body.querySelector('input')?.focus({ preventScroll: true })
  }
  draw()
  confirmBox(moteAsk(facts()).title, [body], [{ label: CTEXT.connect, padNo: true, later: 500, run: () => doConnect(link, share, { both: both && tick, back: comesBack(share, N.data) }) }])
}
// One request, never repeated by the page. What it needs here goes on first, as the question said. When it was for nothing, sharing
// goes off again; "play from your other Motes" stays on, since another claim may count on it by then, and that is said (as in doPlay).
async function doConnect (link, share, { both, back }) {
  const title = h('h3', {}, CTEXT.connecting); const said = h('p', { role: 'status' }, CTEXT.half)
  const close = modal(title, said, h('div', { class: 'foot' }, h('span', {}), h('span', { class: 'acts' }, h('button', { class: 'btn sm sec', type: 'button', onclick: () => close() }, 'close'))))
  let shared = false; let turned = false; let r
  let was = null
  if (both && shareState(share) === 'off') {
    // read once more: another tab may have turned it on by now, and then it is not this press's to turn off
    const read = await readLists()
    if (!read.share || !read.near) share = { ...share, on: null, unread: true }
    else {
      share = R.share
      if (comesBack(share, N.data) !== back && shareState(share) === 'off') { // more would get in than the question said
        if (said.isConnected) askMote(link, share); else tellLink({ connect: link })
        return
      }
    }
  }
  CN.claiming = true
  try {
    if (both && !share.unread && shareState(share) === 'off') try { was = sharedNow(); R.share = await R.shares.after(engine.share.set({ ...shareChange(true, share), link: false })); shared = true } catch (e) { shared = !!e.late } // then it goes one way, and the answer says so
    turned = await playHere(true)
    r = await engine.remotes.play({ ...link.join, name: '', ...(isPin(share?.pin) && link.pin && { pin: link.pin, both }) })
  } catch (e) {
    CN.claiming = false
    const text = codeFailed(e, link.join, link.name, turned)
    if (said.isConnected) { title.textContent = CTEXT.notConnected; said.replaceChildren(...text) } else toast(text, 'bad')
    // without a status nothing answered, and it may have connected: then sharing stays, and the notice says to whom
    if (shared && e.status) await takeBack(was)
    drawAsk(); loadRemotes(); return
  }
  if (shared && r.both !== 'yes') await takeBack(was)
  R.last.delete(r.id); R.listings.delete(r.id); R.status.delete(r.id)
  await refreshCache(); await Promise.all([loadRemotes(), nearbyOn() && loadNearby()])
  CN.claiming = false
  // closed meanwhile: the notice of what it was given comes up by itself
  if (!said.isConnected) { toast(joinDone(r)); askListing(r.id); drawAsk(); return }
  showAnswer({ name: link.name || r.name, rid: r.id, pid: r.pair, otherwise: both ? r.both === 'yes' ? 'mine' : r.both : null, old: Array.isArray(r.same) ? r.same : [] })
}
// "it is mine" was pressed for a device that offered the other direction: this Mote plays from it from now on.
async function playsBack (p) {
  await playHere(p.stream)
  await refreshCache(); await loadRemotes()
  const x = R.list.find(e => e.pair === p.pid)
  if (!x) return
  if (!$('#modal').hidden || !theater.hidden) { askListing(x.id); return }
  showAnswer({ name: p.name, rid: x.id, pid: p.pid })
}

// The answer on either side: read from both directions until it works, one press is left or something is missing.
function showAnswer (a) {
  let began = Date.now(); let read = 0; let sig = ''; let told = false
  const box = h('div', { data: { pad: 'no' } })
  const old = (a.old || []).map(id => R.list.find(x => x.id === id)).filter(Boolean)
  const pairOf = () => N.data?.pairs.find(p => a.pid ? p.pid === a.pid : !!a.ip && p.ip === a.ip && p.name === a.name)
  const draw = () => {
    const x = R.list.find(e => e.id === a.rid); const pair = pairOf()
    const m = connectAnswer({
      name: x?.name && !/^[\d.:]+$/.test(x.name) ? x.name : a.name,
      takes: a.rid ? takesOf({ status: R.status.get(a.rid), relay: R.listings.get(a.rid)?.relay === true, on: playFacts().on === true, tried: Date.now() - began }) : null,
      gives: givesOf(pair, a.otherwise === 'card' && Date.now() - began > 60e3 ? null : a.otherwise),
      reached: x?.reached || pair?.from || '',
      mine: N.data?.name,
      vpn: R.vpn.has(a.rid)
    })
    const now = JSON.stringify(m)
    if (now === sig) return m
    sig = now
    const fk = box.contains(document.activeElement) ? document.activeElement.dataset.k : null
    const b = (k, label, run, cls = '') => h('button', { class: 'btn sm' + cls, type: 'button', data: { k }, onclick: run }, label)
    box.replaceChildren(...[
      h('div', { class: 'done' }, h('span', { class: 'dot ' + ({ works: 'live', missing: 'warn' }[m.state] ?? 'wait'), 'aria-hidden': 'true' }),
        h('div', { role: 'status' }, h('h3', {}, m.title), m.lines.map(t => h('p', {}, asStep(t), t === BTEXT.vpnMay && [' ', vpnHelp()])), m.away && small(m.away, ' ', !m.isAway && h('button', { class: 'link', type: 'button', data: { k: 'ca-away' }, onclick: showAwayGuide }, 'what to do')))),
      old.length > 0 && m.state !== 'asking' && small(sameWords(old.map(o => o.name)), ' ', h('button', { class: 'link', type: 'button', data: { k: 'ca-old' }, onclick: async () => {
        for (const o of old.splice(0)) try { await engine.remotes.remove(o.id) } catch (e) { toast(e.message, 'bad') }
        await refreshCache(); await loadRemotes(); sig = ''; draw()
      } }, CTEXT.oldEntry)),
      h('div', { class: 'foot' }, h('span', {}), h('span', { class: 'acts' }, m.state === 'asking'
        ? b('ca-done', 'close', () => close(), ' sec')
        : m.state === 'missing'
          ? [b('ca-done', CTEXT.leave, () => close(), ' sec'), b('ca-again', CTEXT.tryAgain, () => { began = Date.now(); read = 0; if (a.rid) R.status.delete(a.rid); tick() })]
          : [b('ca-more', CTEXT.another, () => { close(); askConnect() }, ' sec'), b('ca-done', CTEXT.done, () => close())]))].filter(Boolean))
    if (fk) (inDlg(box, fk) || inDlg(box, 'ca-done'))?.focus({ preventScroll: true })
    // what this device gave was shown just now: its notice needs no press (bridge/API.md "Both directions")
    if (m.state !== 'asking' && pair?.isNew && !pair.via && !told) { told = true; N.reads.after(engine.nearby.seen(pair.pid)).then(j => { N.data = checkNearby(j); drawNearby() }, () => { told = false }) }
    return m
  }
  const tick = () => {
    if (!box.isConnected) { clearInterval(t); CN.shown = null; drawAsk(); return }
    const m = draw(); const now = Date.now()
    if (document.hidden || now - read < (m.state === 'asking' ? 2000 : 4000)) return
    read = now
    if (a.rid && R.status.get(a.rid) !== 'online' && now - began < 30e3) askListing(a.rid)
    if (nearbyOn() && m.state !== 'works') loadNearby()
  }
  CN.shown = a.pid ?? null
  draw()
  const close = modal(box)
  $('#modal').firstElementChild.setAttribute('aria-label', CTEXT.title)
  const t = setInterval(tick, 1000)
  tick()
}

function qrPicture (qr, cls = 'qr') {
  const w = qr.size + 8 // four modules of margin on each side: readers need them
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  for (const [k, v] of Object.entries({ viewBox: `0 0 ${w} ${w}`, class: cls, role: 'img', 'aria-label': 'QR code of the link', 'shape-rendering': 'crispEdges' })) svg.setAttribute(k, v)
  svg.style.width = `${w * 5}px`
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', svgPath(qr)); svg.append(path)
  return svg
}
// A link as a picture for another device's camera: dark on white, whatever the page's colours are.
// extra: what stands under the code in place of the usual note. -> close(), or nothing when it does not fit a code
function showQr (link, title, extra) {
  const qr = encodeQr(link)
  if (!qr) { toast('This link is too long for a QR code.', 'bad'); return }
  const svg = qrPicture(qr)
  const close = modal(h('h3', {}, title), svg, h('p', { class: 'mono qrlink' }, link), ...(extra || [h('p', {}, NTEXT.qr)]),
    h('div', { class: 'foot' }, h('span', {}), h('span', { class: 'acts' },
      h('button', { class: 'btn sm sec', type: 'button', onclick: () => close() }, 'close'),
      h('button', { class: 'btn sm', type: 'button', onclick: () => copyText(link, BTEXT.linkCopied) }, 'copy link'))))
  return close
}

const SHELF_LABEL = { movies: 'movies', shows: 'shows', music: 'music', audiobooks: 'audiobooks', other: 'other' }

// #/on/<id>: what another bridge has on its disk, grouped like the catalog.
function showRemote ({ quiet = false } = {}) {
  const r = pageRoute()
  if (r.view !== 'on') return
  if (!quiet) leaveForPage(r)
  const back = h('a', { class: 'back', href: href.devices() }, icon('back'), ' devices')
  if (engine.mode !== 'bridge') return noBridgeHere(h('h1', { class: 'display' }, BTEXT.title))
  const x = R.list.find(e => e.id === r.id)
  if (!x) {
    if (!R.loaded) {
      view.replaceChildren(back, h('p', { class: 'quietline' }, 'reading the bridge…'))
      refreshCache().then(st => st ? loadRemotes().then(() => showRemote({ quiet: true })) : bridgeSilent('on', back))
      return
    }
    view.replaceChildren(back, h('h1', { class: 'display' }, BTEXT.title), h('p', { class: 'quietline' }, BTEXT.unknown, ' ', h('a', { class: 'link', href: href.devices() }, 'devices')))
    document.title = 'devices · Mote'
    return
  }
  if (!R.last.has(x.id)) askListing(x.id)
  document.title = x.name + ' · Mote'
  const st = R.status.get(x.id) || 'asking'
  const l = R.listings.get(x.id)
  const words = stateWords(st, { name: x.name, addr: x.addr, count: l?.torrents.length || 0, via: x.via, vpn: R.vpn.has(x.id) })
  const bytes = l ? l.entries.reduce((n, e) => n + e.size, 0) : 0
  const place = placeRows({ sources: librarySources(), remotes: R.list, listings: R.listings }).find(p => p.id === x.id)
  const head = h('div', { class: 'thead' }, h('h1', { class: 'display' }, x.name),
    h('div', { class: 'sub' }, h('span', {}, h('span', { class: 'dot ' + STATE_DOT[st], 'aria-hidden': 'true' }), ' ', remoteLine({ state: st, count: l?.torrents.length || 0, bytes, addr: x.addr, via: x.via, reached: x.reached })),
      place?.filtered && h('span', { class: 'pshown' }, NAV_TEXT.showingOnly)),
    h('p', { class: 'placeacts' },
      ...(place?.actions || []).map(a => h('button', { class: 'btn sm' + (a.filter === 'all' ? ' sec' : ''), type: 'button', data: { k: a.k }, onclick: () => chooseScope(a.filter, { home: a.filter !== 'all' }) }, a.label)),
      // a revoked library offers its own remove in the notice below
      st !== 'revoked' && [
        h('button', { class: 'link', type: 'button', data: { k: 'rn:' + x.id }, 'aria-label': 'Rename ' + x.name, onclick: () => askRename(x) }, 'rename'),
        h('button', { class: 'link danger', type: 'button', data: { k: 'rm:' + x.id }, 'aria-label': 'Remove ' + x.name, onclick: () => askRemove(x) }, 'remove')
      ]))
  const hinted = hintLine(hintsNow([x]))
  const body = hinted ? [h('p', { class: 'quietline' }, hinted, ' ', h('a', { class: 'link', href: href.plugins(), data: { k: 'on-plugins' }, onclick: () => { PL.toMotes = true } }, HINT_TEXT.see))] : []
  if (st !== 'online' && st !== 'asking') {
    body.push(h('p', { class: 'notice', role: 'status' }, words.view, ' ',
      st === 'offline' && h('button', { class: 'link', type: 'button', data: { k: 'retry' }, onclick: () => askListing(x.id) }, 'try again'),
      st === 'revoked' && x.via === 'nearby' && [h('button', { class: 'link', type: 'button', data: { k: 'again' }, onclick: () => askAgain(x) }, 'ask again'), ' · '],
      st === 'revoked' && h('button', { class: 'link danger', type: 'button', onclick: () => askRemove(x) }, 'remove'),
      st === 'revoked' && words.steps?.map(stepLine)))
    if (words.vpn) body.push(h('p', { class: 'small', data: { k: 'vpn-may' } }, words.vpn, ' ', vpnHelp()))
    if (words.hint) body.push(h('p', { class: 'small' }, words.hint, st !== 'revoked' && words.steps?.map(stepLine)))
  } else if (!l) body.push(empty(words.view))
  const askedThere = thereList(x.id)
  if (askedThere) body.push(askedThere)
  cornersReset()
  if (l) {
    const groups = remoteShelves(l.entries)
    if (!groups.length && st === 'online') body.push(empty(words.view))
    const whole = wholeCat()
    for (const g of groups) {
      const s = deviceShelf(whole, g.items)
      body.push(h('section', { class: 'shelf' }, heading(SHELF_LABEL[g.id], g.items.length),
        s.filed.length > 0 && h('div', { class: 'grid' + shapeClass(s.grid) }, s.filed.map(x => remoteTile(x.e, x.held, x.shape))),
        s.loose.length > 0 && h('div', { class: 'grid' + (s.filed.length ? ' gap-top' : '') }, s.loose.map(e => remoteTile(e, null, 'wide')))))
    }
    if (l.truncated) body.push(h('p', { class: 'small' }, BTEXT.shown(l.torrents.length)))
  }
  const fk = focusKeyOf(document.activeElement); const y = scrollY
  view.replaceChildren(back, head, ...body, h('footer', { class: 'fine' }, (R.listings.get(x.id)?.relay === true ? BTEXT.footerLends : BTEXT.footer)(x.name)))
  followChoice()
  if (fk) byFocusKey(fk)?.focus({ preventScroll: true })
  if (quiet) scrollTo(0, y)
}

// A torrent on a linked library's page. held: the film, show, album or book it is (catalog.js torrentItem): its
// picture, else a cover made from its title, as everywhere else; the torrent's own name stays the caption.
function remoteTile (e, held, shape) {
  const k = e.cls?.kind || 'other'
  const line = [e.cls?.detail, fmtBytes(e.size), lib.has(e.h) && 'in your library'].filter(Boolean).join(' · ')
  const it = held?.item
  return mediaTile({
    link: href.torrent(e.h),
    k: 'rt:' + e.h.slice(0, 12),
    onclick: () => openFromRemote(e),
    title: it ? it.title || it.name : e.n,
    caption: e.n,
    year: it && (held.kind === 'movie' || held.kind === 'show' ? tileYear(it) : it.year),
    sub: line,
    th: it?.th || lib.get(e.h)?.th,
    own: it?.ownTh,
    seed: it ? it.id : e.h,
    shape,
    // drawn on a wide tile; a poster or a square says it to screen readers only
    badge: shape === 'wide' ? KIND_LABEL[k] : null,
    said: shape === 'wide' ? null : KIND_LABEL[k],
    corner: { ...torrentCorner(e), name: e.n }
  })
}

// Opening one adds it to the user's own library, as a share link does: its name, its trackers and
// (until the torrent's own metadata replaces it) the file list. Nothing else crosses over.
function openFromRemote (e) {
  const cur = lib.get(e.h)
  if (cur?.net) return // no torrent here, whatever the other bridge took it for
  // a list cut short (cut) is never stored as the file list: the torrent's own metadata brings it
  lib.upsert(e.h, { n: cur?.n || e.n, tr: libraryTrackers(cur?.tr, e.tr), ...(cur?.files || e.cut ? {} : { size: e.size, files: e.files.map(f => ({ p: f.p, l: f.l })) }) })
  noteTold(e.h, e.told)
}

function showPlugins ({ quiet = false } = {}) {
  const r = pageRoute()
  if (r.view !== 'plugins') return
  if (!quiet) { S.cur = null; V.hash = null; S.from = S.fromKey = null; closeTheater(false); gc() }
  renderTabs(r); renderSubnav(null)
  if (document.activeElement !== qInput) qInput.value = ''
  document.title = 'plugins · Mote'
  if (!PL.host) { view.replaceChildren(h('h1', { class: 'display' }, 'plugins'), empty('Plugins are not available here.')); return }
  const list = PL.host.list()
  const fk = focusKeyOf(document.activeElement)
  const y = scrollY
  const zipInput = h('input', { type: 'file', accept: '.zip,application/zip', hidden: true, onchange: ev => { const f = ev.target.files?.[0]; ev.target.value = ''; if (f) addZip(f) } })
  const repoForm = h('form', { class: 'omni', onsubmit: ev => { ev.preventDefault(); const v = ev.target.repo.value; ev.target.repo.value = ''; addRepo(v) } },
    h('input', { name: 'repo', id: 'repo-q', placeholder: 'github.com/owner/repo', 'aria-label': 'Repository address', autocomplete: 'off', spellcheck: 'false' }),
    h('button', { class: 'btn', type: 'submit' }, 'add'))
  const suggested = !PL.repos.some(x => canonRepo(x.repo.address) === canonRepo(SUGGESTED_REPO)) &&
    h('p', { class: 'quietline' }, 'Mote’s own repository: ', h('span', { class: 'mono' }, SUGGESTED_REPO), ' ', h('button', { class: 'link', type: 'button', onclick: () => addRepo(SUGGESTED_REPO) }, 'add it'))
  const failed = PL.failed && h('div', { class: 'notice pfail', role: 'alert' },
    h('p', {}, `${PL.failed.title} was not installed. It failed these checks:`),
    h('ul', {}, PL.failed.errors.slice(0, 20).map(e => h('li', {}, e))),
    h('button', { class: 'link', type: 'button', onclick: () => { PL.failed = null; showPlugins({ quiet: true }) } }, 'dismiss'))
  const disk = (PL.offers.length > 0 || PL.gone.length > 0) && h('section', { class: 'pdisk', 'aria-label': 'on the bridge’s disk' }, h('h3', { class: 'bh3' }, 'on the bridge’s disk'),
    h('div', { class: 'list' },
      PL.offers.map(o => h('div', { class: 'row' }, h('div', { class: 'ficon' }, icon('plug')),
        h('div', { class: 'rmain' }, h('span', { class: 'rt' }, o.id, h('span', { class: 'pver' }, ' ' + o.version)), h('div', { class: 'rs' }, h('span', {}, OFFER_TEXT[o.why]))),
        h('div', { class: 'ract' }, h('button', { class: 'btn sm', type: 'button', onclick: () => installDiskOffer(o) }, o.why === 'new' ? 'install' : 'use this copy')))),
      PL.gone.map(id => h('div', { class: 'row' }, h('div', { class: 'ficon' }, icon('plug')),
        h('div', { class: 'rmain' }, h('span', { class: 'rt' }, pluginName(id)), h('div', { class: 'rs' }, h('span', {}, 'removed from the bridge’s disk elsewhere'))),
        h('div', { class: 'ract' },
          h('button', { class: 'btn sm sec', type: 'button', onclick: () => keepGone(id) }, 'keep'),
          h('button', { class: 'btn sm sec', type: 'button', onclick: () => { const p = PL.host.get(id); if (p) removePlugin(rowModel(p, { annotated: lib.annotatedBy(id) })) } }, 'remove here'))))))
  view.replaceChildren(...[
    h('h1', { class: 'display' }, 'plugins'),
    h('p', { class: 'small' }, 'Plugins add search sources, tabs and media types. Each runs in a sandbox with only the access you agreed to. Kept in this browser. ',
      h('a', { class: 'link', href: 'https://github.com/JaminB/mote/blob/main/PLUGINS.md', target: '_blank', rel: 'noopener noreferrer' }, 'how plugins work'), ' · ',
      h('a', { class: 'link', href: href.about(), data: { k: 'pl-about' } }, FRONT_TEXT.about)),
    failed,
    PL.host.held() && list.length > 0 && h('p', { class: 'notice' }, 'Plugins are paused: the page opened in this section, so none was started. ',
      h('button', { class: 'link', type: 'button', onclick: () => { PL.host.release(); classifySoon(); showPlugins({ quiet: true }) } }, 'start plugins')),
    h('section', { class: 'shelf' }, heading('installed', list.length),
      list.length ? h('div', { class: 'plist' }, list.map(pluginRow)) : empty('No plugins. Add one from a zip file or a repository.')),
    h('section', { class: 'shelf' }, heading('add a plugin'),
      h('div', { class: 'actions' }, zipInput, h('button', { class: 'btn', type: 'button', onclick: () => zipInput.click() }, 'add from zip'), h('span', { class: 'small' }, 'or drop a .zip on the page')),
      !PL.store.durable && h('p', { class: 'quietline' }, 'IndexedDB is unavailable: plugins are kept for this visit only.'),
      h('p', { class: 'small' }, 'A library file can carry plugins too: ', h('a', { class: 'link', href: href.backup(), data: { k: 'pl-backup' } }, 'backup'), '.'),
      disk),
    hintsBlock(),
    h('section', { class: 'shelf' }, heading('repositories', PL.repos.length), repoForm, suggested, ...PL.repos.map(repoBlock)),
    h('section', { class: 'shelf', id: 'pthrough', 'aria-label': 'through the bridge', hidden: true })
  ].filter(Boolean))
  drawThrough()
  // what the bridge says now, on entering and once a bridge connects; a failure leaves the block out
  if (engine.mode === 'bridge' && (!quiet || !BR.info && !BR.asked)) { BR.asked = true; loadBridgeInfo().then(drawThrough).catch(() => {}) }
  if (quiet) scrollTo(0, y)
  if (fk) byFocusKey(fk)?.focus({ preventScroll: true })
  if (PL.toMotes) { PL.toMotes = false; const at = $('#pmotes'); at?.scrollIntoView(); at?.focus({ preventScroll: true }) }
  // storage used: read after drawing, so the list never waits on IndexedDB
  for (const p of list) {
    PL.store.kv(p.id, p.rec.data).usage().then(u => {
      const was = PL.usage.get(p.id)?.bytes
      PL.usage.set(p.id, u)
      if (was !== u.bytes && pageRoute().view === 'plugins' && $('#modal').hidden) showPlugins({ quiet: true })
    }).catch(() => {})
  }
}

/* ---- settings, playback: what the page itself does when it plays, with or without a bridge ---- */
function showPlayback ({ quiet = false } = {}) {
  const r = pageRoute()
  if (r.view !== 'playback') return
  if (!quiet) { S.cur = null; V.hash = null; S.from = S.fromKey = null; closeTheater(false); gc() }
  renderTabs(r); renderSubnav(null)
  if (document.activeElement !== qInput) qInput.value = ''
  document.title = 'playback · Mote'
  const now = decks.can ? fadeOf(lib.pref('fade')) : 0
  const fk = focusKeyOf(document.activeElement)
  view.replaceChildren(
    h('h1', { class: 'display' }, 'playback'),
    h('p', { class: 'small' }, 'Kept in this browser.'),
    h('div', { class: 'bset' }, h('div', { class: 'bfield' },
      h('label', { class: 'field', for: 'set-fade' }, 'fade between songs', h('span', {},
        h('select', { id: 'set-fade', data: { k: 'set-fade' }, disabled: !decks.can || null, 'aria-describedby': 'set-fade-n', onchange: ev => { lib.setPref('fade', fadePref(+ev.target.value)); showPlayback({ quiet: true }) } },
          FADES.map(n => h('option', { value: String(n), selected: n === now || null }, n ? n + ' seconds' : 'off'))))),
      h('small', { id: 'set-fade-n', 'aria-live': 'polite' }, fadeWords(now, decks).map(t => h('span', { class: 'bnote' }, t))))))
  if (fk) byFocusKey(fk)?.focus({ preventScroll: true })
}

/* ---- settings, reading: how the reader behaves (readset.js). The type and the paper are chosen in the reader. ---- */

const readChoices = () => readSettings(lib.pref('read'))
const chooseReading = (k, v) => lib.setPref('read', packSettings({ ...readChoices(), [k]: v }) || null)

function showReading ({ quiet = false } = {}) {
  const r = pageRoute()
  if (r.view !== 'reading') return
  if (!quiet) { S.cur = null; V.hash = null; S.from = S.fromKey = null; closeTheater(false); gc() }
  renderTabs(r); renderSubnav(null)
  if (document.activeElement !== qInput) qInput.value = ''
  document.title = 'reading \u00b7 Mote'
  const set = readChoices()
  const left = goneBooks(markedBooks(), hh => lib.has(hh))
  const T = SETTINGS_TEXT
  const fk = focusKeyOf(document.activeElement)
  const keptHost = h('section', { class: 'keptbooks' })
  const tick = (k, label, note) => h('div', { class: 'bfield' },
    h('label', { class: 'opt' }, h('input', { type: 'checkbox', checked: set[k] || null, data: { k: 'set-' + k }, 'aria-describedby': `set-${k}-n`, onchange: ev => { chooseReading(k, ev.target.checked); showReading({ quiet: true }) } }), ' ' + label),
    h('small', { id: `set-${k}-n` }, h('span', { class: 'bnote' }, note)))
  view.replaceChildren(
    h('h1', { class: 'display' }, T.title),
    h('p', { class: 'small' }, 'Kept in this browser.'),
    h('div', { class: 'bset readset' },
      h('div', { class: 'bfield' },
        h('label', { class: 'field', for: 'set-foot' }, T.foot, h('span', {},
          h('select', { id: 'set-foot', data: { k: 'set-foot' }, 'aria-describedby': 'set-foot-n', onchange: ev => { chooseReading('foot', ev.target.value); showReading({ quiet: true }) } },
            FOOTS.map(f => h('option', { value: f, selected: f === set.foot || null }, T.footForms[f]))))),
        h('small', { id: 'set-foot-n' }, h('span', { class: 'bnote' }, T.footNote))),
      tick('slide', T.slide, T.slideNote),
      tick('forward', T.forward, T.forwardNote),
      tick('awake', T.awake, T.awakeNote),
      tick('form', T.form, T.formNote),
      tick('other', T.other, T.otherNote)),
    h('p', { class: 'small readnote' }, T.under),
    ...left.slice(0, 1).map(() => h('p', { class: 'small readnote' }, CLEAR_TEXT.kept(left.length) + ' ',
      h('button', { class: 'link', type: 'button', data: { k: 'left-save' }, onclick: () => saveMarks(left) }, CLEAR_TEXT.saveAll), ' · ',
      h('button', { class: 'link', type: 'button', data: { k: 'left-clear', pad: 'no' }, onclick: () => { const then = () => showReading({ quiet: true }); const still = goneBooks(markedBooks(), hh => lib.has(hh)); if (still.length) askClear(still, { gone: true, then }); else then() } }, CLEAR_TEXT.clear))),
    keptHost)
  const ours = fk?.startsWith('kept:')
  if (fk && !ours) byFocusKey(fk)?.focus({ preventScroll: true })
  drawKeptBooks(keptHost, ours && fk)
}

// The books this browser keeps for itself (keptbooks.js). With a bridge only what is left from before is shown, to remove it.
async function drawKeptBooks (el, focus) {
  const list = await keptBooks.list()
  if (!keptBooks.on || !el.isConnected) return
  if (!list.length && engine.mode === 'bridge') { el.replaceChildren(); if (focus) view.focus({ preventScroll: true }); return }
  const T = KEPT_TEXT
  const again = () => drawKeptBooks(el, 'kept:')
  el.replaceChildren(h('h2', {}, T.title),
    h('p', { class: 'small' }, list.length ? T.total(list.length, list.reduce((sum, b) => sum + b.size, 0)) : T.none),
    ...(list.length ? [h('div', { class: 'list' }, list.map(b => {
      const name = b.title || b.path.split('/').pop()
      return h('div', { class: 'row' },
        h('div', { class: 'ficon' }, icon('file')),
        h('div', { class: 'rmain' }, h('span', { class: 'rt' }, name), h('div', { class: 'rs' }, h('span', {}, [lib.get(b.h)?.n, fmtBytes(b.size)].filter(Boolean).join(' \u00b7 ')))),
        h('div', { class: 'ract' }, h('button', { class: 'btn sec sm', type: 'button', data: { k: 'kept:' + key(b.h, b.i) }, 'aria-label': `${T.remove} ${name}`, onclick: () => keptBooks.remove(b.h, b.i).then(again) }, T.remove)))
    })), h('p', {}, h('button', { class: 'link', type: 'button', data: { k: 'kept:all' }, onclick: () => keptBooks.clear().then(again) }, T.all))] : []))
  if (focus) (byFocusKey(focus) ?? el.querySelector('button') ?? view).focus({ preventScroll: true })
}

/* ------------------------------------------------------------------- backup */
// Export and import the library as one file. Every decision and every word is in libfile.js and
// libplan.js; this only draws them. The pending file and the undo record live here, in memory: a
// reload drops them (rule 5: nothing new is persisted).
const IO = {
  pending: null, // a File that arrived on another screen (drop, launch, paste)
  stage: 'idle', // idle | reading | preview | running | result
  file: null, // { name, size, data: unpack(), counts, checks, kinds }
  local: null, // snapshot({ art: false }) the preview compares with
  rev: null, // lib.revision() when `local` was taken
  mode: 'add',
  take: { progress: true, edits: true, art: true, marks: false, back: false },
  backup: true,
  plan: null,
  error: null, // a notice above the drop zone
  status: '', // the import column's status line
  progress: null, // { done, total }
  result: null, // resultModel() or the undo line
  undo: null,
  ex: { key: null, snap: null, list: null, m: null, parts: null, bytes: null, seq: 0, timer: null, status: '', alert: false, building: false }
}
const pluginSig = () => (PL.host?.list() || []).map(p => p.id + ':' + p.rec.sha256 + ':' + JSON.stringify(p.rec.settings || {})).join()
const coarse = () => matchMedia('(pointer: coarse)').matches
// one painted frame; a hidden tab paints none, so a timer stands in
const frame = () => new Promise(resolve => { requestAnimationFrame(() => setTimeout(resolve, 0)); setTimeout(resolve, 100) })

// -> false when the user did not want it after all: only the app can know that
async function downloadBytes (bytes, name) {
  if (saver) return saver.bytes(bytes, name)
  const a = h('a', { href: URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' })), download: name, hidden: true })
  document.body.append(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 10000)
  return true
}

/** A library file from anywhere: read here, or kept until the backup page opens. */
function openLibraryFiles (files) {
  const file = files[0]
  if (files.length > 1) toast(IO_TEXT.oneAtATime(file.name))
  if (pageRoute().view === 'backup') { readLibFile(file); return }
  IO.pending = file
  location.hash = href.backup()
}

// Export: one snapshot per library revision, then a pack per choice of parts (debounced, newest wins).
const exportKey = () => lib.revision() + ':' + RD.rev + ':' + pluginSig()
async function ensureExport () {
  const key = exportKey()
  if (IO.ex.key === key || IO.ex.building) return
  IO.ex.building = true
  try {
    const snap = await librarySnapshot()
    const list = (PL.host?.list() || []).map(({ id, rec }) => ({ id, rec })) // as they are now; the ticks decide in repack
    const m = await measure(snap, list)
    Object.assign(IO.ex, { key, snap, list, m, bytes: null })
    if (!IO.ex.parts) IO.ex.parts = { ...EXPORT_DEFAULTS }
  } catch (err) {
    IO.ex.status = IO_TEXT.buildFailed(err.message || String(err)); IO.ex.alert = true
  } finally { IO.ex.building = false }
  if (pageRoute().view === 'backup') {
    if (IO.stage === 'running') updateSave(); else showBackup({ quiet: true })
  }
  // the library changed while the snapshot was taken: take it again
  if (IO.ex.key && IO.ex.key !== exportKey() && pageRoute().view === 'backup') ensureExport()
}
function repack (wait = 200) {
  clearTimeout(IO.ex.timer)
  IO.ex.bytes = null
  // a pack under way holds the ticks of before (perhaps settings just left out): it must not become the file
  const seq = ++IO.ex.seq
  updateSave()
  IO.ex.timer = setTimeout(async () => {
    const { snap, list, m } = IO.ex
    if (!snap) return
    try {
      const parts = exportParts(exportShown(exportRows(m)), IO.ex.parts)
      const bytes = await pack(selectParts(snap, parts), await choosePlugins(list, parts))
      if (seq !== IO.ex.seq) return
      IO.ex.bytes = bytes
    } catch (err) { IO.ex.status = IO_TEXT.buildFailed(err.message || String(err)); IO.ex.alert = true }
    updateSave()
  }, wait)
}
function updateSave () {
  const btn = $('#io-save'); if (!btn) return
  const b = IO.ex.bytes
  const big = b != null && b.length > FILE_LIMITS.file
  btn.textContent = saveLabel(b == null ? null : b.length)
  btn.disabled = b == null || big
  btn.setAttribute('aria-busy', b == null ? 'true' : 'false')
  if (IO.ex.refocus && !btn.disabled) { IO.ex.refocus = false; if (document.activeElement === document.body) btn.focus({ preventScroll: true }) }
  const n = $('#io-big'); if (n) n.hidden = !big
  const st = $('#io-exstatus'); if (st) { st.textContent = IO.ex.status; st.setAttribute('role', IO.ex.alert ? 'alert' : 'status') }
}

// The summary block: this library (export) or the file (import) read the same way.
function ioCard (total, kinds, pics) {
  return h('div', { class: 'iocard' },
    h('p', { class: 'tot' }, h('b', {}, total.split(' ')[0]), ' ' + total.split(' ').slice(1).join(' ')),
    kinds && h('p', { class: 'kinds' }, kinds),
    pics.length > 0 && h('div', { class: 'iomosaic', 'aria-hidden': 'true' }, pics.map(([th, seed]) => h('i', artProps(th, seed)))))
}

function exportColumn () {
  const items = lib.all()
  const m = IO.ex.m
  const parts = IO.ex.parts || EXPORT_DEFAULTS
  const hasPlugins = (PL.host?.list() || []).length > 0
  const out = [h('h2', { id: 'io-ex-h' }, 'export')]
  if (items.length) {
    const withArt = items.filter(e => e.th).slice(0, 8)
    const pics = [...withArt, ...items.filter(e => !e.th)].slice(0, 8).map(e => [e.th || null, e.h])
    out.push(ioCard(plural(items.length, 'torrent').replace(/^\d+/, items.length.toLocaleString('en-US')), kindsLine(kindCounts(items.map(e => e.cls?.kind))), pics))
  }
  const rows = m
    ? exportRows(m)
    : exportRows({ torrents: { n: items.length, bytes: 0 }, progress: { n: items.length }, edits: { n: items.length }, art: { n: items.length }, plugins: { n: hasPlugins ? 1 : 0 }, settings: { n: hasPlugins ? 1 : 0 } }).map(r => ({ ...r, count: '…', size: '…' }))
  const shown = exportShown(rows)
  if (!shown.length) return h('section', { class: 'ioex', 'aria-labelledby': 'io-ex-h' }, out, empty(m ? IO_TEXT.nothing : IO.ex.status || '…'))
  const opt = r => {
    const { on, off } = exportTick(r, parts)
    return h('label', { class: 'opt' + (off ? ' off' : ''), title: r.hint || null },
      h('input', { type: 'checkbox', checked: on || null, disabled: r.fixed || off || !m || null, data: { k: 'io-part:' + r.id }, onchange: ev => { IO.ex.parts[r.id] = ev.target.checked; if (rows.some(x => x.needs === r.id)) showBackup({ quiet: true }); repack() } }),
      h('span', {}, r.label, r.hint && h('small', { class: 'small' }, r.hint)),
      h('span', { class: 'n' }, r.count),
      h('span', { class: 'sz' }, r.size))
  }
  const name = libFileName(new Date())
  out.push(
    h('fieldset', { class: 'ioparts' }, h('legend', { class: 'sr' }, 'what to include'), shown.map(opt)),
    h('p', { class: 'small never' }, IO_TEXT.never),
    h('div', { class: 'iosave' },
      h('button', { class: 'btn', type: 'button', id: 'io-save', data: { k: 'io-save' }, disabled: true, 'aria-busy': 'true', onclick: async () => {
        if (!IO.ex.bytes) return
        if (saver) {
          let said
          try { said = await downloadBytes(IO.ex.bytes, name) ? HOST_TEXT.saved(name) : '' } catch (err) { said = saveFailed(err) }
          IO.ex.status = said; IO.ex.alert = false
          if (said !== HOST_TEXT.saved(name)) { updateSave(); return }
        } else {
          downloadBytes(IO.ex.bytes, name)
          IO.ex.status = IO_TEXT.saved(name); IO.ex.alert = false
        }
        // the keys were asked for in that file only
        // (the button is off while the next file is made: the focus comes back to it then)
        if (parts.keys) { parts.keys = false; showBackup({ quiet: true }); repack(); IO.ex.refocus = true }
        updateSave()
      } }, saveLabel(null)),
      h('span', { class: 'mono' }, name)),
    h('p', { class: 'notice', id: 'io-big', hidden: true }, IO_TEXT.tooBig),
    h('p', { class: 'iostatus', id: 'io-exstatus', role: 'status' }, IO.ex.status))
  return h('section', { class: 'ioex', 'aria-labelledby': 'io-ex-h' }, out)
}

// Import
// no `accept`: Android's picker greys out extensions it has no type for; the content decides anyway
const libInput = h('input', { type: 'file', id: 'lib-input', hidden: true, onchange: ev => { const f = ev.target.files?.[0]; ev.target.value = ''; if (f) readLibFile(f) } })
document.body.append(libInput)
const chooseLibFile = () => libInput.click()

function dropZone () {
  const btn = h('button', {
    class: 'iodrop',
    type: 'button',
    id: 'io-drop',
    data: { k: 'io-drop' },
    'aria-describedby': 'io-reads',
    onclick: chooseLibFile,
    ondragenter: () => btn.classList.add('over'),
    ondragover: ev => { ev.preventDefault(); btn.classList.add('over') },
    ondragleave: () => btn.classList.remove('over')
  }, coarse() ? 'choose file' : h('span', {}, 'drop a library file here', h('br'), 'or ', h('span', { class: 'or' }, 'choose file')))
  return btn
}

async function readLibFile (file) {
  if (IO.stage === 'running') return
  Object.assign(IO, { stage: 'reading', error: null, status: IO_TEXT.reading(plainFileName(file.name)), result: null, plan: null, file: null })
  showBackup({ quiet: true })
  let data
  try {
    if (file.size > FILE_LIMITS.file) throw Object.assign(new Error(), { code: 'too-large' })
    let bytes
    try { bytes = new Uint8Array(await file.arrayBuffer()) } catch { throw Object.assign(new Error(), { code: 'unreadable' }) }
    data = await unpack(bytes, { migrate: lib.migrate, cleanOverride: lib.cleanOverride })
  } catch (err) {
    Object.assign(IO, { stage: 'idle', error: fileErrorText(err.code), status: '' })
    showBackup({ quiet: true })
    $('#io-drop')?.focus()
    return
  }
  const checks = new Map()
  for (const p of data.plugins) checks.set(p.id, entryCheck(p, p.zip ? await fromZip(p.zip) : null))
  const kinds = new Map()
  const kindOf = e => { if (!kinds.has(e.h)) kinds.set(e.h, lib.kindOf(e)); return kinds.get(e.h) }
  IO.file = { name: plainFileName(file.name), size: file.size, data, counts: countParts(data.payload), checks, kindOf }
  Object.assign(IO, { mode: 'add', take: { progress: true, edits: true, art: true, marks: false, back: false }, backup: true })
  IO.local = await librarySnapshot({ art: false })
  IO.rev = lib.revision()
  await frame() // the status paints before the plan is worked out
  replan()
  Object.assign(IO, { stage: 'preview', status: '' })
  showBackup({ quiet: true })
  $('#io-im-h')?.focus()
}
// the library, and beside it where each book was left
async function librarySnapshot (how) { return { ...await lib.snapshot(how), books: bookMarks.toFile(), marks: marksToFile(bookMarks.files()) } }
const plainFileName = n => String(n || 'library file').replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 80)
function replan () {
  IO.plan = importPlan(IO.local, IO.file.data.payload, { mode: IO.mode, parts: IO.take, marksHere: f => bookMarks.read(f), hasArt: lib.hasArt, kindOf: IO.file.kindOf })
}
const planSig = p => JSON.stringify([p.adds.map(a => a.h), p.updates.map(u => [u.h, u.what]), p.removes.map(r => r.h), p.lists.put.map(l => l.h), p.lists.remove.map(l => l.h), p.books, p.marks && [p.marks.fresh, p.marks.gone]])

function cancelImport () {
  Object.assign(IO, { stage: 'idle', file: null, plan: null, local: null, error: null, status: '' })
  showBackup({ quiet: true })
  $('#io-drop')?.focus()
}

async function runImport () {
  // a second press while the library is looked at again below must not start a second import
  if (IO.stage !== 'preview') return
  IO.stage = 'running'
  if (lib.revision() !== IO.rev) {
    const was = planSig(IO.plan)
    try {
      IO.local = await librarySnapshot({ art: false }); IO.rev = lib.revision()
      replan()
    } catch (err) { Object.assign(IO, { stage: 'preview', error: String(err.message || err) }); showBackup({ quiet: true }); return }
    if (planSig(IO.plan) !== was) { IO.stage = 'preview'; IO.status = IO_TEXT.changed; showBackup({ quiet: true }); return }
  }
  const p = IO.plan
  IO.stage = 'running'; IO.error = null; IO.status = ''
  const big = p.adds.length + p.updates.length + p.removes.length > 200 || p.adds.some(a => a.entry.th || a.entry.files?.some(f => f.th)) || p.updates.some(u => u.takesArt)
  IO.progress = big ? { done: 0, total: p.adds.length + p.updates.length + p.removes.length } : null
  showBackup({ quiet: true })
  try {
    if (p.mode === 'replace' && IO.backup) {
      try {
        // a backup that is too large to import again would be no backup: packBackup keeps it under the limit
        const { bytes } = await packBackup(await librarySnapshot(), await pluginSection(PL.host?.list() || [], { settings: true }))
        if (!await downloadBytes(bytes, libFileName(new Date(), 'before-import'))) throw new Error('not saved') // nothing is replaced without it
      } catch {
        Object.assign(IO, { stage: 'preview', status: '', error: IO_TEXT.backupFailed, progress: null })
        showBackup({ quiet: true }); return
      }
    }
    const before = await lib.snapshot({ only: touchedHashes(p), art: true, local: true })
    let shown = 0
    const res = await lib.applyImport(batchOf(p), {
      onProgress: (done, total) => {
        const bar = $('#io-meter'); if (bar) { bar.style.width = (100 * done / Math.max(1, total)).toFixed(1) + '%'; bar.parentElement.setAttribute('aria-valuenow', String(done)) }
        if (Date.now() - shown >= 1000) { shown = Date.now(); const t = $('#io-progress'); if (t) t.textContent = IO_TEXT.importing(done, total) }
      }
    })
    if (!res.ok) {
      const back = await lib.applyImport(undoBatch(undoOf(p, before, res.stamps), lib.stampOf), { exactArt: true })
      Object.assign(IO, { stage: 'preview', error: back.ok ? IO_TEXT.full : IO_TEXT.fullStuck, progress: null })
      IO.local = await librarySnapshot({ art: false }); IO.rev = lib.revision(); replan()
      showBackup({ quiet: true }); return
    }
    bookMarks.fromFile(p.books)
    const marks = p.marks?.on ? await takeMarks(bookMarks, p.marks.take, { back: p.marks.back }) : null
    IO.undo = undoOf(p, before, res.stamps)
    IO.undo.stays = { books: p.books?.length, marks: marks?.added }
    Object.assign(IO, { stage: 'result', result: resultModel(p, true, res.waiting, marks), progress: null })
  } catch (err) {
    Object.assign(IO, { stage: 'preview', error: err.code === 'readonly' ? IO_TEXT.readOnly : String(err.message || err), progress: null })
  }
  showBackup({ quiet: true })
  $('#io-done')?.focus()
}

async function undoImport () {
  if (!IO.undo) return
  const { stays } = IO.undo
  const b = undoBatch(IO.undo, lib.stampOf)
  IO.undo = null
  const res = await lib.applyImport(b, { exactArt: true }).catch(err => ({ ok: false, err }))
  IO.result = { line: res.ok ? undoneText(b.skipped, stays) : IO_TEXT.fullStuck, note: null, undo: false, undone: true }
  showBackup({ quiet: true })
  $('#io-done')?.focus()
}

function previewBlock () {
  const f = IO.file
  const p = IO.plan
  const st = lib.status()
  const model = previewModel(p, { ...f.data.meta, dropped: f.data.dropped }, {
    fileName: f.name,
    fileBytes: f.size,
    fileCounts: f.counts,
    localParts: (() => { const c = countParts(IO.local); return { progress: c.progress > 0, edits: c.edits > 0 || IO.local.cols?.length > 0 } })(),
    tight: fits(lib.usage(), p) === 'tight',
    detail: st.detail
  })
  const pics = f.data.payload.items.filter(e => e.th).slice(0, 8).map(e => [e.th, e.h])
  const again = () => { replan(); showBackup({ quiet: true }) }
  const tickOf = (id, label, note) => h('label', { class: 'opt' },
    h('input', { type: 'checkbox', checked: IO.take[id] || null, data: { k: 'io-take:' + id }, onchange: ev => { IO.take[id] = ev.target.checked; again() } }),
    h('span', {}, label, note && h('small', { class: 'small' }, note)))
  const row = r => {
    const head = [h('b', { class: r.bad ? 'bad' : null }, r.verb + ' ' + r.n), h('span', {}, r.words)]
    if (!r.names) return h('div', { class: 'plain' }, head)
    return h('details', {}, h('summary', { data: { k: 'io-row:' + (r.key || r.verb) } }, head),
      h('ul', {}, r.names.map(n => h('li', {}, n)), r.more && h('li', {}, r.more)))
  }
  return [
    h('p', { class: 'iometa' }, h('span', { class: 'mono' }, model.name), h('span', {}, model.made), h('span', {}, model.size),
      h('button', { class: 'link', type: 'button', data: { k: 'io-another' }, onclick: chooseLibFile }, 'choose another file')),
    ioCard(model.total, model.kinds, pics),
    model.newer && h('p', { class: 'small' }, model.newer),
    model.left && h('p', { class: 'small' }, model.left),
    h('p', { class: 'iolead', id: 'io-lead' }, model.lead),
    model.rows.length > 0 && h('div', { class: 'ioout', 'aria-labelledby': 'io-lead' }, model.rows.map(row)),
    model.take.length > 0 && h('fieldset', { class: 'ioparts' }, h('legend', { class: 'small' }, 'take from the file'),
      model.take.map(t => h('label', { class: 'opt' },
        h('input', { type: 'checkbox', checked: IO.take[t.id] || null, data: { k: 'io-take:' + t.id }, onchange: ev => { IO.take[t.id] = ev.target.checked; again() } }),
        h('span', {}, t.label), h('span', { class: 'sz' }, t.count)))),
    model.marks && h('fieldset', { class: 'ioparts iomarks' }, h('legend', { class: 'small' }, model.marks.line),
      model.marks.here && h('p', { class: 'small' }, model.marks.here),
      model.marks.add && tickOf('marks', model.marks.add.label, model.marks.add.note),
      model.marks.back && IO.take.marks && h('p', { class: 'small' }, model.marks.back.line),
      model.marks.back && IO.take.marks && tickOf('back', model.marks.back.label)),
    h('fieldset', { class: 'iomode' }, h('legend', { class: 'sr' }, 'how to import'),
      model.modes.map(m => h('label', {},
        h('input', { type: 'radio', name: 'io-mode', value: m.id, checked: IO.mode === m.id || null, 'aria-describedby': 'io-mode-' + m.id, data: { k: 'io-mode:' + m.id }, onchange: () => { IO.mode = m.id; again() } }),
        h('span', {}, m.label), h('small', { id: 'io-mode-' + m.id }, m.words)))),
    model.backupOffer && h('label', { class: 'opt' }, h('input', { type: 'checkbox', checked: IO.backup || null, data: { k: 'io-backup' }, onchange: ev => { IO.backup = ev.target.checked } }), IO_TEXT.backup),
    ...(model.backupOffer ? backupNotes(PL.host?.list() || [], IO.local.marks?.length > 0) : []).map(t => h('p', { class: 'small' }, t)),
    ...model.notices.map(n => h('p', { class: 'notice' }, n)),
    h('div', { class: 'ioact' },
      h('button', { class: 'btn' + (model.button.danger ? ' danger' : ''), type: 'button', data: { k: 'io-go' }, disabled: model.button.disabled || null, onclick: runImport }, model.button.label),
      h('button', { class: 'btn sec', type: 'button', data: { k: 'io-cancel' }, onclick: cancelImport }, 'cancel'))
  ]
}

function pluginsBlock () {
  const list = IO.file?.data.plugins || []
  if (!list.length) return null
  const rows = pluginRows(list, PL.host?.list() || [], IO.file.checks)
  const review = async e => {
    const r = await fromZip(e.zip)
    const c = zipCheck(e, r)
    if (!c.ok) { toast(`${e.name}: failed the checks: ${c.error}`, 'bad'); return }
    offerPackage(r.pkg, librarySource(IO.file.name, e.source), { settings: e.settings, left: e.left })
  }
  const useSettings = (e, name) => confirmBox(IO_TEXT.settingsTitle, [h('p', {}, IO_TEXT.settingsBody(name, secretKeys(PL.host.get(e.id)?.rec.manifest).length > 0))], [{
    label: 'use them',
    run: async () => { const rec = PL.host.get(e.id)?.rec; if (rec && await savePluginSettings(e.id, settingsToTake(rec.manifest, e.settings, rec))) showBackup({ quiet: true }) }
  }])
  return h('section', { class: 'ioplug', 'aria-labelledby': 'io-pl-h' },
    h('h3', { id: 'io-pl-h' }, 'plugins in this file'),
    h('p', { class: 'small' }, IO_TEXT.pluginsLead),
    h('div', { class: 'list' }, rows.map(r => {
      const e = list.find(x => x.id === r.id)
      return h('div', { class: 'row' },
        h('div', { class: 'rmain' }, h('span', { class: 'rt' }, r.name, h('span', { class: 'pver' }, ' ' + r.version)), h('div', { class: 'rs' }, h('span', { class: r.failed ? 'bad' : null }, r.text), r.keys && h('span', {}, r.keys), r.asks && h('span', {}, r.asks), r.from && h('span', {}, r.from)), claimLine(PL.host?.get(e.id)?.rec)),
        h('div', { class: 'ract' },
          PL.host && r.action === 'review' && h('button', { class: 'btn sm sec', type: 'button', data: { k: r.key }, onclick: () => review(e) }, 'review'),
          PL.host && r.action === 'settings' && h('button', { class: 'link', type: 'button', data: { k: r.key }, onclick: () => useSettings(e, r.name) }, 'use its settings')))
    })))
}

function importColumn () {
  const out = [h('h2', { id: 'io-im-h', tabindex: '-1', data: { k: 'io-im-h' } }, 'import')]
  if (lib.status().readOnly) return h('section', { class: 'ioim', 'aria-labelledby': 'io-im-h' }, out, h('p', { class: 'notice' }, IO_TEXT.readOnly))
  const status = h('p', { class: 'iostatus', role: 'status', id: 'io-status' }, IO.status)
  if (IO.stage === 'reading') out.push(status)
  else if (IO.stage === 'running') {
    out.push(h('p', { id: 'io-progress', 'aria-live': 'polite' }, IO.progress ? IO_TEXT.importing(0, IO.progress.total) : ''))
    if (IO.progress) out.push(h('div', { class: 'meter', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(IO.progress.total), 'aria-valuenow': '0', 'aria-label': 'Importing' }, h('i', { id: 'io-meter', style: { width: '0%' } })))
  } else if (IO.stage === 'preview') {
    out.push(IO.error && h('p', { class: 'notice', role: 'alert' }, IO.error), status, ...previewBlock(), pluginsBlock())
  } else if (IO.stage === 'result' && IO.result) {
    const r = IO.result
    out.push(h('div', { role: 'status' },
      h('p', { class: 'iodone', id: 'io-done', tabindex: '-1', data: { k: 'io-done' } }, r.line, r.undo && h('button', { class: 'btn sm sec', type: 'button', data: { k: 'io-undo' }, onclick: undoImport }, 'undo')),
      r.note && h('p', { class: 'small' }, r.note)))
    if (r.undone) out.push(dropZone(), h('p', { class: 'small', id: 'io-reads' }, IO_TEXT.reads))
    else out.push(h('p', { class: 'small' }, h('a', { class: 'link', href: href.list('files') }, 'go to files'), ' · ', h('button', { class: 'link', type: 'button', data: { k: 'io-another' }, onclick: chooseLibFile }, 'import another file')))
    out.push(pluginsBlock())
  } else {
    out.push(IO.error && h('p', { class: 'notice', role: 'alert' }, IO.error), status, dropZone(), h('p', { class: 'small', id: 'io-reads' }, IO_TEXT.reads))
  }
  return h('section', { class: 'ioim', 'aria-labelledby': 'io-im-h' }, out)
}

function showBackup ({ quiet = false } = {}) {
  const r = pageRoute()
  if (r.view !== 'backup') return
  if (!quiet) { S.cur = null; V.hash = null; S.from = S.fromKey = null; closeTheater(false); gc() }
  if (!quiet) IO.ex.refocus = false
  if (!quiet && IO.ex.parts?.keys) { IO.ex.parts.keys = false; IO.ex.bytes = null }
  renderTabs(r); renderSubnav(null)
  if (document.activeElement !== qInput) qInput.value = ''
  document.title = 'backup · Mote'
  const fk = focusKeyOf(document.activeElement)
  const y = scrollY
  let sst = null
  try { sst = SY.status } catch { /* a redraw before the sync is set up at boot */ }
  const ss = sst?.state
  view.replaceChildren(
    h('h1', { class: 'display' }, 'backup'),
    h('p', { class: 'small' }, IO_TEXT.intro),
    h('p', { class: 'small' }, syncLine(sst, { bridge: engine.mode === 'bridge' }) + (engine.mode === 'bridge' && (ss === 'synced' || ss === 'syncing') ? IO_TEXT.shared : '')),
    h('div', { class: 'io' }, exportColumn(), importColumn()))
  if (quiet) scrollTo(0, y)
  if (fk) byFocusKey(fk)?.focus({ preventScroll: true })
  updateSave()
  // the last snapshot is packed even when the library moved on since (playback saves progress every
  // few seconds): waiting for one that is current could keep "save file" disabled for as long as it plays
  if (IO.ex.snap && IO.ex.bytes == null) repack(0)
  ensureExport()
  if (!quiet && IO.pending) { const f = IO.pending; IO.pending = null; readLibFile(f) }
}
// The library changed under the page (sync, another tab, playback): the export is made again; an
// open preview is checked again when its button is pressed.
lib.onChange(() => {
  if (pageRoute().view !== 'backup' || IO.stage === 'running' || IO.stage === 'reading' || !$('#modal').hidden) return
  clearTimeout(IO.ex.redraw)
  IO.ex.redraw = setTimeout(() => { if (IO.stage !== 'running') { showBackup({ quiet: true }) } }, 500)
})

/* --------------------------------------------------------------------- boot */

// Each history entry carries how many of Mote's own lie behind it, so a remote's back never leaves Mote
// (pad-tv.js padBack). An entry the page never saw is a new one, one past the entry it came from.
function navStamp () {
  const d = navDepth(history.state)
  NAV.fresh = d == null
  if (d != null) { NAV.depth = d; return }
  NAV.depth = NAV.seen ? NAV.depth + 1 : 0
  history.replaceState(stampNav(history.state, NAV.depth), '')
}
navStamp(); NAV.seen = true
addEventListener('popstate', () => { const d = navDepth(history.state); if (d != null) NAV.depth = d })
addEventListener('hashchange', navStamp)
addEventListener('hashchange', route)
addEventListener('hashchange', () => maybeSyncPluginsDisk())
$('#skip').addEventListener('click', ev => { ev.preventDefault(); view.focus() })
// copies a closed or crashed tab left behind; one another open tab uses is locked (holdTemp)
navigator.storage?.getDirectory?.().then(async r => {
  if (!navigator.locks) return
  for await (const [n] of r.entries()) {
    if (isTemp(n)) navigator.locks.request(tempLock(n), { ifAvailable: true }, l => l && r.removeEntry(n).catch(() => {})).catch(() => {})
  }
}).catch(() => {})
const warned = new Set()
const STORE_WORDS = {
  index: 'Local storage is full. Remove torrents or export the library.',
  quota: 'Browser storage is full: older thumbnails were dropped and new ones are not kept.',
  write: 'Could not save file lists in this browser. They are listed again when a torrent opens.'
}
lib.onError(kind => {
  const k = STORE_WORDS[kind] ? kind : 'index'; if (!warned.has(k)) { warned.add(k); toast(STORE_WORDS[k], 'bad') }
})
// It stays until somebody has seen it: after a reload nothing would say so again. One message, whatever number of lists.
const PUSHED = { names: new Set(), box: null }
lib.onPushedOut(names => {
  for (const n of names) PUSHED.names.add(n)
  PUSHED.box?.remove()
  const closed = () => { PUSHED.names.clear(); PUSHED.box = null }
  PUSHED.box = toast(pushedLine([...PUSHED.names]), 'bad', { label: 'backup', stay: true, closed, run: () => { closed(); location.hash = href.backup() } })
})
// Above the start: from here on the module waits, and what runs meanwhile finds every const and let ready (lint:
// names/ready-before-start).
const SY = { status: null, reported: false }
let keptBooks = createKeptBooks(null) // until the database is open
// What is kept of each ebook (bookmarks.js): in a store of its own, read before the first view. Another tab says what it wrote.
const marksLine = typeof BroadcastChannel === 'function' ? new BroadcastChannel('mote:marks') : null
const bookMarks = createMarkStore({
  storage: safeStorage(),
  channel: marksLine,
  onStamp: (id, kind) => sync.changed(id, kind),
  onChange: () => { RD.rev++; paintReads(); RD.mounted?.news(); if (!RD.key) { clearTimeout(kept.timer); kept.timer = setTimeout(() => refreshSection(), 300) } },
  onFail: err => console.warn('places in books are kept in memory only', err)
})
function safeStorage () { try { return window.localStorage } catch { return null } }
if (marksLine) marksLine.onmessage = ev => bookMarks.heard(ev.data).then(() => dropStored(bookMarks, noteDrafts))
const sync = createSync({
  transport: bridgeLibrary,
  lib: withMarks(lib, bookMarks),
  onGone: () => lookBack(),
  onStatus: st => {
    const first = SY.status?.state !== 'synced' && st.state === 'synced' && st.arrived
    SY.status = st
    updateStoreLine()
    if (st.state === 'synced' && sync.idle()) bookMarks.synced(st.at)
    if (first && arrivedText(st.arrived)) toast(arrivedText(st.arrived))
  },
  onReport: rep => {
    if (SY.reported || !rep.rejected?.length) return
    SY.reported = true
    toast(`The bridge did not store ${plural(rep.rejected.length, 'library entry', 'library entries')} (${rep.rejected[0].why}). They stay in this browser.`, 'bad')
  }
})
let SW = { hadController: false, changed: false } // of the service worker (pwa.js controllerChanged)

// Another tab saved: heard from before the first read, so nothing written while this page starts is missed, and
// taken over once plugins and lookups have started (a view may be drawn then).
let hearTabs
const hearing = new Promise(resolve => { hearTabs = resolve })
addEventListener('storage', e => { hearing.then(() => e.key === MANIFEST ? lib.refresh() : lib.refreshList(e.key)) })

// Detail (file lists, thumbnails) lives in IndexedDB; navigator.locks keeps two tabs from writing
// the index at the same moment. Without either the library still works (see library.js).
const idb = await openAtStart(globalThis.indexedDB, { toast, reload: () => location.reload() })
lib.configure({
  backend: idb,
  lock: navigator.locks ? fn => navigator.locks.request('mote:db', () => fn()) : undefined,
  spare: [NOW_KEY] // the player's state gives way to the library and the playlists
})
await lib.load()
await bookMarks.load(lib.indexedMarks(), idb)
await dropStored(bookMarks, noteDrafts) // before the bridge brings what other devices made of those notes
if (bookMarks.durable) lib.dropMarks(lib.indexedMarks()) // an older page put them in the library's index
RD.texts = createTexts(idb)
keptBooks = createKeptBooks(idb, { estimate: navigator.storage?.estimate && (() => navigator.storage.estimate()) })
keptBooks.prune(lib)
RD.details = createTexts(idb, DETAILS.max, DETAILS.mine)
RD.timings = createTexts(idb, TIMINGS.max, TIMINGS.mine)
// Ebooks in torrents that were here before Mote listed them as books: their file lists are looked through when the page is
// idle. What holds none is remembered in this browser alone, so nothing is looked at twice and nothing is stamped.
;(window.requestIdleCallback || setTimeout)(async () => {
  try {
    const was = await RD.texts.read(LOOKED)
    const looked = new Set(Array.isArray(was?.none) ? was.none : [])
    const { none } = await lib.lookForTexts(looked)
    if (none.length) await RD.texts.write(LOOKED, { at: Date.now(), none: [...looked, ...none].filter(hh => lib.has(hh)) })
  } catch (err) { console.warn('the library could not be looked through for books', err) }
})
// Audiobooks indexed before .m4b was known as audio: their file lists are read again, once per browser.
if (!lib.pref('m4b')) (window.requestIdleCallback || setTimeout)(() => lib.reindexOthers().then(() => { if (!lib.needsReindex()) lib.setPref('m4b', 1) }).catch(() => {}))
// plugins: loaded (not started) before the first view, so their tabs and claims are in place; a
// broken plugin only shows up as broken in the plugins section
try { await startPlugins(idb) } catch (err) { console.warn('plugins unavailable', err) }
await startBookInfo(idb)
await startMediaInfo(idb)
if (lib.status().readOnly) toast('Library was written by a newer version of Mote. Changes here are not saved.', 'bad')
hearTabs()

// Sync with the bridge's copy of the library (bridge/API.md, "library"). The bridge only stores
// documents; js/sync.js decides what to send and adopt.
lib.onStamp((id, kind) => sync.changed(id, kind))
{
  const rate = (h, i) => (tv?.hash === h && tv.idx === i ? tv.video : audio)?.playbackRate
  const tell = watchTeller({ bridge: bridgeMarks, storage: localStorage, rate })
  lib.onWatched((h, i, what) => typeof what === 'boolean' ? tell.marked(h, i, what) : tell.playing(h, i, what))
  onConnected(tell.again); tell.again() // it may be connected already
}
onLibrary(rev => sync.remoteRev(rev))
addEventListener('visibilitychange', () => { if (document.hidden) sync.flush() })
// Where the library is kept, for the files footer.
function storeLine () {
  const st = lib.status()
  const where = syncLine(SY.status, { bridge: engine.mode === 'bridge' })
  const notes = [
    st.legacy && 'Browser storage is too full for the new index; the library is kept in its older single-entry format.',
    st.detail === 'none' && 'File lists and thumbnails are not kept between visits here (IndexedDB is unavailable).',
    st.detail === 'memory' && 'File lists and thumbnails are kept for this visit only (IndexedDB is unavailable).'
  ].filter(Boolean)
  return [where, ...notes].join(' ')
}
function updateStoreLine () { const el = $('#syncline'); if (el) el.textContent = storeLine() }
async function connectSync (st) {
  if (engine.mode !== 'bridge') { sync.disconnect(); return }
  await sync.connect(st?.library ?? null)
}
await engine.init() // bridge probe works on plain http too (e.g. a phone on the LAN); only in-page WebTorrent needs a secure context
comeBack() // not before: a press on play goes to the bridge, or to the page when there is none
await soon(refreshCache()) // what is on disk, so the first view already marks it; a bridge that does not answer never holds the view back
platform = await currentPlatform()
renderMode()
await soon(loadRemotes()) // other bridges' pivots are there from the first view; their lists arrive later
connectSync(C.state)
maybeSyncPluginsDisk()
LOOK.start()
// the search index is built when the page is idle, so the first search does not pay for it
;(window.requestIdleCallback || setTimeout)(() => lib.warmSearch())
if (!engine.supported() && !HOST && held?.kind !== 'bridge') {
  // no in-page streaming here (plain http): the bridge is the only way, so home (or #/about) is all this shows
  renderTabs(parseRoute(''))
  view.replaceChildren(...(parseRoute(location.hash).view === 'about' ? frontView(true) : homeView(cat(), lib.all())).filter(Boolean))
  if (parseRoute(location.hash).view === 'netlink') showNetLink(parseRoute(location.hash).value)
  if (held) { const link = held; held = null; openLink(link) }
} else {
  await route()
}
LINKS.resume()
// covers and tags from inside the files: whatever is in the library and still has something to read
lib.onChange(schedulePeekScan)
lib.onChange(() => heardBack.tidy(lib.has)) // removed here or on another device
lib.onChange(() => keptBooks.prune(lib)) // a torrent that left the library takes its kept book along
schedulePeekScan()
lib.onChange(wantInfo)
wantInfo()
lib.onChange(wantMedia)
wantMedia()
// the queue stops while offline (it keeps what it had not asked yet); back online, it carries on
addEventListener('online', () => { if (mediaOn()) MI.info?.resume(); wantMedia(); wantInfo() })
// What is on disk changes without the page (warming, eviction, another tab): read /state again every
// few seconds while visible, and redraw catalog screens only when a cached/kept marker changed.
setInterval(async () => {
  if (engine.mode !== 'bridge') { if (sync.status().state !== 'off') { sync.disconnect(); updateStoreLine() } return }
  if (document.hidden) return
  await refreshCache()
  drawDisk() // before a redraw below: focus then moves along with the line's links, not off the page
  restoreTrackers()
  // /state says whether this bridge keeps a library and at which revision; the events stream's
  // _lib usually gets there first, this catches a bridge that restarted or was swapped
  const L = C.state?.library
  const ss = sync.status().state
  if (C.state && (ss === 'off' || (ss === 'local') === !!L?.available)) connectSync(C.state)
  else if (L?.available) sync.remoteRev(L.rev)
  updateStoreLine()
  maybeSyncPluginsDisk()
  const sig = (C.state?.torrents || []).map(t => t.infoHash + torrentSummary(t).mark + t.files.map(f => fileState(f).state).join('/')).join()
  const changed = sig !== C.sig
  const v = pageRoute().view
  const busy = !$('#modal').hidden // a dialog is open: keep the change for the next tick rather than redraw under it
  if (!busy) C.sig = sig
  if (v === 'disk') { if (!busy) refreshSection(true) } else if (changed && !busy && SECTION_VIEWS.has(v)) refreshSection(true)
  if (S.cur && V.hash === S.cur) renderDiskBar()
}, 3000)

/* ---------------------------------------------------------- installed app */

// The service worker (sw.js): WebTorrent's streams plus the app shell offline. Where the browser
// cannot host one (plain http on the LAN), and inside the Android app, which has the page's files itself, none of this runs and the page is as it always was.
if (!HOST && workerSupported({ serviceWorker: 'serviceWorker' in navigator, secure: window.isSecureContext })) {
  const sw = navigator.serviceWorker
  const controlled = !!sw.controller
  SW.hadController = controlled
  sw.addEventListener('controllerchange', () => { SW = controllerChanged(SW); renderUpdate() })
  engine.registerWorker().then(async reg => {
    const urls = warmUrls({ controlled, page: location.href, entries: performance.getEntriesByType('resource') })
    if (urls.length) (await sw.ready).active?.postMessage({ type: 'mote:warm', urls })
    // a tab left open for days still learns about a new worker when it comes back into view
    let checked = Date.now()
    addEventListener('visibilitychange', () => { if (!document.hidden && !S.play && !tv && Date.now() - checked > 3600e3) { checked = Date.now(); reg.update().catch(() => {}) } })
  }).catch(err => console.warn('service worker', err))
}
function renderUpdate () {
  const busy = !!(S.video || S.play || S.dl.size)
  const btn = $('#update')
  const show = updateNotice({ ...SW, busy }) === 'show'
  if (show && !btn.onclick) btn.onclick = () => location.reload()
  header({ update: show })
}
setInterval(() => { if (SW.changed) renderUpdate() }, 2000) // hidden while playing or saving, back when idle

// Install: a quiet word in the header, only while the browser offers it (Chromium's
// beforeinstallprompt); iOS has no prompt, so its home screen gets one line instead (homeView).
function renderInstall () {
  const btn = $('#install')
  const on = installState() === 'button'
  header({ install: on })
  if (!on) return
  btn.onclick = async () => {
    const p = INST.prompt; INST.prompt = null
    p.prompt()
    const { outcome } = await p.userChoice
    if (outcome !== 'accepted') INST.dismissed = true
    renderInstall()
  }
}
addEventListener('beforeinstallprompt', ev => { ev.preventDefault(); INST.prompt = ev; renderInstall() })
addEventListener('appinstalled', () => { INST.installed = true; INST.prompt = null; renderInstall() })
renderInstall()

// Launches into the installed app: .torrent files (file_handlers) and links that focused this
// window instead of opening another (launch_handler focus-existing).
if ('launchQueue' in window) {
  let firstLaunch = true
  window.launchQueue.setConsumer(async params => {
    const files = params.files || []
    const what = launchEntry({ targetURL: params.targetURL || null, fileCount: files.length }, bootUrl, firstLaunch)
    firstLaunch = false
    if (what.files) {
      const libs = []
      for (const handle of files) {
        try {
          const f = await handle.getFile()
          if (fileKind(f.name) === 'library') libs.push(f); else await openTorrentFile(f)
        } catch (err) { toast('Could not read the file: ' + err.message, 'bad') }
      }
      if (libs.length) openLibraryFiles(libs)
      return
    }
    if (!what.url) return
    const u = new URL(what.url)
    const target = launchHash(u.search)?.hash || u.hash
    const at = addressLink(target) // its key never enters the address
    if (at) return openLink(at.link)
    if (target && target !== location.hash) location.hash = target
  })
}

// The same from the Android app: what another app handed to it, never a link that carries a key (handed.js).
// Any app in front can send something without a press here, so: one question, a newer one in its place, and before the answer nothing is in
// the library, no tracker is asked, no swarm joined, and what plays goes on. A dialog the user has open is not taken away for it.
// The name is the sender's word, so the hash stands beside it; and since the question can come, or change, under a finger, "open" waits a second.
function askHanded (it, run) {
  const open = $('#modal').firstElementChild
  if (open && open !== HANDED.dlg) {
    if (!HANDED.next) open.addEventListener('closed', () => setTimeout(() => { const next = HANDED.next; HANDED.next = null; askHanded(...next) }), { once: true })
    HANDED.next = [it, run]
    return
  }
  const short = it.hash?.slice(0, 12)
  confirmBox(`Open ${it.name || short}?`, [
    h('p', {}, it.hash && it.name ? 'Another app sent it and calls it so.' : 'Another app sent it.'),
    short && it.name ? h('p', {}, 'Its hash begins with ', h('code', { class: 'mono' }, short), '.') : null
  ], [{ label: 'open', id: 'handed-open', run, padNo: true }])
  HANDED.dlg = $('#modal').firstElementChild
  const press = $('#handed-open')
  press.disabled = true
  setTimeout(() => { press.disabled = false }, 1000)
}
const takeLine = channelFor(window, 'take')
if (takeLine) {
  createTaker(takeLine, {
    async text (text) {
      const it = await handedText(text)
      if (!it) return toast('Expected a magnet link, info-hash or .torrent file.', 'bad')
      if (it.net) return NETCARD.open(it.net) // the card asks itself, and waits for a dialog that is open
      askHanded(it, () => { if (location.hash === it.target) route(); else location.hash = it.target })
    },
    async file (f) {
      if (fileKind(f.name) === 'library') return askHanded({ name: 'a library file' }, () => openLibraryFiles([f]))
      askHanded(await handedTorrent(new Uint8Array(await f.arrayBuffer())) || { name: 'a .torrent file' }, () => openTorrentFile(f))
    },
    failed: () => toast('Could not read what the other app sent. Try again.', 'bad')
  })
}

/* ------------------------------------------------------------------ remotes (pad-*.js) */
// A phone as this page's remote. Every rule is in js/pad-*.js (tested); this is the glue: where focus goes,
// what a press does here, what the remotes are told. The page hosts only while a remote is paired (or a
// pairing link waits), in one tab at a time (a Web Lock), and only in a secure context.

// Can phones control this Mote? To be a remote itself takes less (remoteAble).
function padOk () { return remoteAble(window) && !!navigator.locks }

function padLoad () {
  let r = null
  try { r = checkHost(JSON.parse(localStorage.getItem(PAD_STORE))) } catch { /* already gone */ }
  PAD.rec = r && sweepPads(r, Date.now())
}
// Every change to the stored record: read, changed and written under one lock (Web Lock mote-pads-rec), so a
// tab never writes back a copy that misses another tab's change (a removed remote must stay removed). A write
// that fails changes nothing, here either, and says so. -> the record saved, or null (nothing to change, or
// not saved)
function padUpdate (change) {
  return navigator.locks.request('mote-pads-rec', () => {
    padLoad()
    const next = change(PAD.rec)
    if (!next) return null
    try { localStorage.setItem(PAD_STORE, JSON.stringify(next)) } catch { toast(PAD_TEXT.unsaved, 'bad'); return null }
    PAD.rec = next
    return next
  })
}

// Where this computer's bridge answers a phone's "what is my address?" (0.10, pad-meet.js hintFrom), read anew each
// time: the address and the setting can change. A slow bridge must not hold up an answer: then what it said last.
// Never in a log or an error text.
async function meetHint () {
  if (engine.mode !== 'bridge') return null
  if (Date.now() - MEET.none < 600e3) return null // a bridge before 0.10: asked again after a while, it may update
  MEET.word ??= meetWord({
    read: async () => {
      const info = await engine.bridgeInfo()
      if (!info.meet) { MEET.none = Date.now(); return { hint: null, info: null } }
      return { hint: hintFrom(info, info.meet.on && await engine.share.get()), info }
    },
    onInfo: meetHeard,
    onHint: hint => PAD.host?.tell(hint)
  })
  return MEET.word.now()
}
// What the switch shows changed, also long after the pane was drawn: a bridge can take seconds to answer.
function meetShown () { return JSON.stringify(BR.meet && [BR.meet.settings?.meet, BR.meet.locked, meetNote(BR.meet)]) }
function meetHeard (info) {
  if (!info) return
  const had = meetShown()
  BR.meet = info
  if (meetShown() !== had && pageRoute().tab === 'remotes') showBridges({ quiet: true })
}
// The owner switched it: phones hear '' (forget what you had) at once, or where to ask as soon as the bridge says it.
function meetSaved (info) {
  BR.meet = info
  MEET.word?.saved(info.settings?.meet === true)
  return meetHint()
}
async function setMeet (on) {
  if (MEET.busy) { showBridges({ quiet: true }); return } // one save at a time: the box shows what is saved
  MEET.busy = true
  try { BR.info = await engine.saveBridgeSettings({ meet: on }); meetSaved(BR.info) } catch (e) { toast(e.message || 'not saved', 'bad') }
  MEET.busy = false
  showBridges({ quiet: true })
}
// The switch in the remotes pane; nothing with a bridge that has no meeting point, or without one.
function meetRow () {
  if (engine.mode !== 'bridge' || typeof BR.meet?.settings?.meet !== 'boolean') return null
  const on = BR.meet.settings.meet; const note = meetNote(BR.meet)
  return h('div', { class: 'meetrow' },
    h('label', { class: 'opt' }, h('input', { type: 'checkbox', checked: on || null, disabled: BR.meet.locked?.includes('meet') || null, data: { k: 'pad-meet' }, 'aria-describedby': 'meet-what', onchange: ev => setMeet(ev.target.checked) }), PAD_TEXT.meet),
    h('p', { class: 'small', id: 'meet-what' }, PAD_TEXT.meetWhat, ' ', docsLink('more', 'remotes', 'the-meeting-point')),
    note && h('p', { class: 'small' }, note))
}

// Host while anything is paired, in the one tab that holds the lock; let go when nothing is.
function padHostSync () {
  const want = padOk() && PAD.rec?.pads.length > 0
  if (want && !PAD.release && !PAD.asking) {
    PAD.asking = true
    navigator.locks.request('mote-pads', async () => {
      PAD.asking = false
      if (!PAD.rec?.pads.length) return
      PAD.host = createPadHost({
        trackers: PAD_TRACKERS, hash: await roomHash(PAD.rec.room), host: () => PAD.rec, tvName: padTvName,
        RTC: RTCPeerConnection, WebSocket, onLive: padLive, onEnd: padEnd, onMessage: padDo,
        meet: meetHint,
        onReach: ok => { PAD.reach = ok; padSays() }, onTrouble: saw => { PAD.trouble = saw && { at: Date.now(), saw }; padSays() }
      })
      await new Promise(resolve => { PAD.release = resolve })
      PAD.host.stop(); PAD.host = null; PAD.release = null; PAD.reach = PAD.trouble = null; padSays()
      padDrawLive()
    }).catch(() => { PAD.asking = false })
  } else if (!want && PAD.release) PAD.release()
}
// The name a remote shows for this page: the bridge's computer name when there is one.
function padTvName () { return N.data?.name || 'Mote' }

async function padLive (s) {
  const saved = await padUpdate(r => seenPad(r, s.id, s.inst, s.name, Date.now()))
  // a claim this page could not keep is no claim: the phone may try again
  if (!saved && s.claim) { s.send({ t: 'no', why: 'busy' }); PAD.host?.kick(s.id); return }
  const name = padName(s)
  toast(s.claim ? PAD_TEXT.pairedToast(name) : PAD_TEXT.connected(name))
  if (s.claim) PAD.waitClose?.()
  PAD.acks.set(s.id, 0); PAD.last.delete(s.id); PAD.art.delete(s.id)
  padSend(true)
  padDrawLive()
  if (!PAD.beat) PAD.beat = setInterval(() => padSend(true), 5000)
}
// A remote's name as this page shows it: the owner's rename, else the phone's own (seenPad).
function padName (s) { return PAD.rec?.pads.find(p => p.id === s.id)?.name || s.name || PAD_TEXT.unnamed }
function padEnd (s) {
  PAD.acks.delete(s.id); PAD.last.delete(s.id); PAD.art.delete(s.id)
  if (!PAD.host?.sessions().length) { clearInterval(PAD.beat); PAD.beat = 0; document.body.classList.remove('pad') }
  padDrawLive()
}

function padDrawLive () {
  header({ remotes: (PAD.host?.sessions() || []).map(padName) })
  if (pageRoute().view === 'bridges' && pageRoute().tab === 'remotes') showBridges({ quiet: true })
}

/* what a press does here */

// The layer a remote's arrows move in: a menu, a dialog, the player, the full-screen dock, else the page.
function padLayer () {
  if (scopeOpen()) return $('#scope-menu')
  if (DK.menu) return diskMenu
  if (ROW.menu) return rowMenuEl
  if (!$('#modal').hidden) return $('#modal')
  if (!theater.hidden) return theater
  if (!PV.panel.hidden && dock.dataset.lay !== 'wide') return PV.panel // it covers the rest
  if (dock.classList.contains('full')) return dock
  if (FL.find.open) return FINDV.el
  return document.body
}
function padCtx () {
  const a = document.activeElement
  return {
    theater: !theater.hidden,
    reader: !!readerKeys(),
    modal: !$('#modal').hidden,
    menu: scopeOpen() || !!DK.menu || !!ROW.menu,
    typing: !!fieldKind(padField(a)),
    book: !!S.play && !!dk?.book,
    song: !!SB,
    peers: !!PEERS.open,
    dock: !!S.play || !!SB,
    queue: !PV.panel.hidden,
    full: dock.classList.contains('full'),
    focused: padLayer().contains(a) && padTarget(a),
    offer: !theater.hidden && !!tv?.upCard
  }
}
function padField (el) { return el ? { tag: el.tagName, type: el.getAttribute?.('type') || '', padNo: !!el.closest?.('[data-pad="no"]'), editable: el.isContentEditable === true } : {} }

// The 10-foot model (pad-focus.js decides what is a target, spatial.js where an arrow goes): a remote reaches
// what a TV's own menus offer, never a field or a pointer's small buttons. Mouse and keyboard are untouched.
// listed: el came from the query of the target table itself (padItems), so it need not be matched again;
// shown: padItems measured it and it has a size
function padTarget (el, view = viewNow(), listed = false, shown = false) {
  if (!el || el.nodeType !== 1 || el === document.body) return false
  const link = el.matches('a[href]')
  return padClassify({
    hidden: !!el.closest('[hidden]') || (!shown && !el.getClientRects().length),
    disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
    pad: el.dataset.pad || '',
    no: !!el.closest('[data-pad="no"]'),
    skipped: !!el.closest('[data-pad="skip"]'),
    bySkip: el.matches(PAD_SELECT.skip),
    field: el.matches('input, select, textarea, video, audio') || el.isContentEditable === true,
    byTarget: listed || el.matches(PAD_SELECT.target),
    mayPress: padMayPress({ view, danger: !!el.closest('.danger'), link, frame: !!el.closest('#tabs, #subnav') })
  }) === 'target'
}
// Memory is per route and per layer (a dialog's targets are not the page's).
function padRoute (layer = padLayer()) { return pageHash() + (layer === document.body ? '' : '|' + (layer.id || 'layer')) }
// The group an element moves in: { id, enter }, or null for one on its own. An id survives a redraw: the
// box's own data-pad-group, else its kind and its place among the boxes of that kind.
// `boxes` (padBoxes) numbers each kind of box once per pass: asking the page for every box of its kind per
// target made an arrow cost 30 ms in a grid of 800 films.
function padGroup (el, layer, boxes = padBoxes(layer)) {
  const box = el.closest('[data-pad-group], ' + PAD_SELECT.groups)
  if (!box || !layer.contains(box)) return null
  if (boxes.has(box)) return boxes.get(box) // the tiles of one grid share it
  const g = padGroupOf(box, boxes)
  boxes.set(box, g)
  return g
}
function padGroupOf (box, boxes) {
  const named = PAD_GROUPS.find(([sel]) => box.matches(sel))
  if (box.dataset.padGroup || !named) return { id: 'g:' + (box.dataset.padGroup || ''), enter: enterOf(box.dataset.padEnter, named?.[1]) }
  const [sel, enter] = named
  return { id: sel + '#' + boxes.get(sel).get(box), enter: enterOf(box.dataset.padEnter, enter) }
}
function padBoxes (layer) {
  const boxes = new Map()
  for (const [sel] of PAD_GROUPS) boxes.set(sel, new Map([...layer.querySelectorAll(sel)].map((b, i) => [b, i])))
  return boxes
}
// Every target of the layer, measured, as spatial.js takes them.
function padItems (layer = padLayer()) {
  const v = viewNow()
  // measured once: a box of no size is not drawn (hidden), so it needs no other question
  const els = []
  for (const el of layer.querySelectorAll(PAD_SELECT.target + ', [data-pad="target"]')) {
    if (el === theater) continue
    const r = el.getBoundingClientRect()
    if ((r.width || r.height) && padTarget(el, v, !el.dataset.pad, true)) els.push([el, r])
  }
  const seen = new Map()
  const boxes = padBoxes(layer)
  return els.map(([el, r]) => {
    const g = padGroup(el, layer, boxes)
    const index = seen.get(g?.id) || 0; seen.set(g?.id, index + 1)
    return {
      el,
      rect: { x: r.left, y: r.top, w: r.width, h: r.height },
      group: g?.id ?? null,
      enter: g?.enter ?? 'nearest',
      key: itemKey({ k: el.dataset.k, href: el.getAttribute('href'), group: g?.id, index }),
      current: ['page', 'true'].includes(el.getAttribute('aria-current')) || el.getAttribute('aria-checked') === 'true',
      start: el.hasAttribute('data-pad-start'),
      content: layer !== document.body || view.contains(el)
    }
  })
}
function padSmooth () { return matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }
// Focus a target as a remote does: remote mode on, remembered for its route and group (pad-focus.js
// routeMemory), the tab strips brought clear of their fades, the rest into sight. Remembered here rather than
// on focusin: a window without the system's focus (another app in front of the TV's browser) fires none.
function padFocus (el, how = 'center', items = null) {
  document.body.classList.add('pad')
  el.focus({ preventScroll: true })
  const layer = padLayer()
  const item = (items || padItems(layer)).find(x => x.el === el)
  if (item) PAD.mem.remember(padRoute(layer), item.group, item.key)
  const row = el.closest('#tabs, .stabs')
  if (row) reveal(row, el)
  else if (!el.closest('header, #dock')) {
    // the sticky header and the dock cover the page's edges: what scrolls into sight lands between them
    // (one taller than the room between them, a poster on a small screen, shows its top, under the tabs above it)
    const de = document.documentElement
    const top = $('header.top').offsetHeight; const bottom = !dock.hidden && !dock.classList.contains('full') ? dock.offsetHeight : 0
    de.style.scrollPaddingTop = top + 'px'; de.style.scrollPaddingBottom = bottom + 'px'
    const block = el.getBoundingClientRect().height > innerHeight - top - bottom ? 'start' : how
    el.scrollIntoView({ block, inline: 'nearest', behavior: how === 'nearest' ? 'auto' : padSmooth() })
    de.style.scrollPaddingTop = de.style.scrollPaddingBottom = '' // read when the scroll starts; the page's own scrolls keep theirs
  }
  padRing()
}
// The view's start target (play, resume, else the first of the content) -> true, or false when there is none.
// `content`: a start the page makes by itself lands only on the view's own targets, never on a pivot.
function padStart (items = padItems(), content = false) {
  const i = padSpatialStart({ items, content })
  if (i < 0) return false
  padFocus(items[i].el, 'center', items)
  return true
}

// -> true (moved or scrolled), or NOPE_EDGE when nothing lies that way (the remote only ticks).
function padMove (dir) {
  // on the picture of a search, left and right go from person to person; up and down leave it
  const pic = BAND.view?.canvas
  if (pic && document.activeElement === pic && (dir === 'left' || dir === 'right') && BAND.view.press(dir === 'left' ? 'ArrowLeft' : 'ArrowRight')) return true
  const layer = padLayer()
  const items = padItems(layer).filter(x => layer !== FINDV.el || findSide(x.el))
  const at = items.findIndex(x => x.el === document.activeElement)
  const { to } = padSpatialMove({ items, at, dir, memory: PAD.mem.groups(padRoute(layer)) })
  if (to >= 0) { padFocus(items[to].el, 'center', items); return true }
  const across = layer === FINDV.el && findAcross(dir)
  if (across) { padFocus(across, 'nearest'); return true }
  // nothing that way: a page that goes on scrolls (an item's summary, the end of a list), else the edge
  const se = document.scrollingElement
  const a = document.activeElement
  const ar = a && a !== document.body && !a.closest('header, #dock') ? a.getBoundingClientRect() : null
  const s = layer === document.body && padEdge({
    dir,
    room: { up: se.scrollTop, down: se.scrollHeight - se.clientHeight - se.scrollTop },
    viewport: { h: innerHeight },
    at: ar && { x: ar.left, y: ar.top, w: ar.width, h: ar.height },
    band: ar && padBand()
  })
  if (s) { scrollBy({ top: s.scroll, behavior: padSmooth() }); return true }
  return NOPE_EDGE
}

// ok presses targets only; on anything else it lands on the start target.
function padPress () {
  const el = document.activeElement
  if (!padTarget(el) || !padLayer().contains(el)) return padStart()
  el.click()
  return true
}

// A redraw (a new route, a list refreshed about once a second while lookups run) took the focused target:
// put focus back where memory says, else on the start. After a remote's search, on the first result.
function padAfterDraw () {
  PAD.drawT = 0
  const layer = padLayer()
  if (layer === theater) { padRing(); return } // the player's arrows seek: nothing is focused for them
  const a = document.activeElement
  const v = viewNow()
  const lost = !a || a === document.body || a === view || !a.isConnected || !(layer.contains(a) || (layer === FINDV.el && a === qInput)) // the search's field stands in the header
  // most redraws (the dock's clock, a list refreshed) leave focus alone: decided before measuring anything
  if (!lost && PAD.land !== v) { padRing(); return }
  const items = padItems(layer)
  const last = PAD.mem.last(padRoute(layer))
  const was = last != null ? items.findIndex(x => x.key === last) : -1
  const land = padLanding({ pending: PAD.land, view: v, content: items.some(x => x.content) })
  const what = padAfterDrawRule({ focusLost: lost, padMode: document.body.classList.contains('pad'), had: was >= 0, land })
  if (land) PAD.land = ''
  if (what === 'restore') padFocus(items[was].el, 'nearest', items)
  else if (what === 'start' && padStart(items, true)) { /* focused, ring drawn */ } else {
    // an empty view gives no start: a search with no results keeps its box (ok there searches, not leaves)
    if (what === 'start' && v === 'search' && lost) qInput.focus({ preventScroll: true })
    padRing()
  }
}
function padDrawn () { if (document.body.classList.contains('pad') && !PAD.drawT) PAD.drawT = requestAnimationFrame(() => quietly(padAfterDraw)) }
new MutationObserver(padDrawn).observe(view, { childList: true, subtree: true })
for (const el of [theater, dock, $('#modal'), $('#subnav')]) new MutationObserver(padDrawn).observe(el, { childList: true, subtree: true })
// focus moved by other means (a dialog opening, the page's own restore): the ring follows or goes
addEventListener('focusin', () => padRing())

// The ring: one floating box (or a bar under a tab) above the page and the dock, never clipped by a strip
// that scrolls; it glides between targets (style.css #padring). Shown only in remote mode (body.pad).
document.body.append(padRingEl)
// The room the page's own targets are seen in: below the sticky header, above the mini dock.
function padBand () {
  const bottom = !dock.hidden && !dock.classList.contains('full') ? dock.getBoundingClientRect().top : innerHeight
  return { top: $('header.top').getBoundingClientRect().bottom, bottom }
}
function padRing () {
  const el = document.activeElement
  if (!document.body.classList.contains('pad') || !padTarget(el)) { padRingEl.hidden = true; return }
  if (padRingOn !== el) { padRingSeen.disconnect(); padRingSeen.observe(el); padRingOn = el }
  const inner = el.dataset.padRing ? el.querySelector(el.dataset.padRing) : PAD_RINGS.filter(([t]) => el.matches(t)).map(([, part, how]) => how === 'up' ? el.closest(part) : el.querySelector(part)).find(Boolean)
  const row = !!inner && !el.contains(inner) // a row: rows lie close together, so its ring is drawn tight
  const under = el.matches(PAD_SELECT.under)
  const page = padLayer() === document.body // the page's ring goes under a card asking something (askbar)
  const r = (inner || el).getBoundingClientRect()
  const clip = el.closest('#tabs, .stabs, .apptabs, .ptabs')?.getBoundingClientRect()
  const lift = inner && el.matches('.tile > *') && !matchMedia('(prefers-reduced-motion: reduce)').matches ? LIFT : 1
  const b = ringBox({ x: r.left, y: r.top, w: r.width, h: r.height }, {
    kind: under ? 'under' : 'box',
    grow: row ? 1 : 6,
    // the picture lifts as the ring arrives: measured before or after its own scale, the ring is the same
    scale: lift === 1 || inner.getBoundingClientRect().width > inner.offsetWidth + 0.5 ? 1 : lift,
    viewport: { w: document.documentElement.clientWidth, h: innerHeight },
    clip: clip && { x: clip.left, y: clip.top, w: clip.width, h: clip.height },
    band: page && !el.closest('header, #dock') ? padBand() : null
  })
  if (!b) { padRingEl.hidden = true; return }
  padRingEl.className = (under ? 'under' : 'box') + (page ? ' page' : '')
  Object.assign(padRingEl.style, { transform: `translate(${b.x}px, ${b.y}px)`, width: b.w + 'px', height: b.h + 'px' })
  padRingEl.hidden = false
}
addEventListener('scroll', () => padRing(), { capture: true, passive: true })
addEventListener('resize', () => padRing(), { passive: true })
addEventListener('animationend', () => padRing(), true) // a view's entry animation moves its tiles
addEventListener('transitionend', () => padRing(), true) // a tile's lift

function padMedia () { return !theater.hidden ? tv?.video : S.play ? audio : null }

// what has the listener's volume: the dock's is not that of its element, which may be fading
function padSound () { return !theater.hidden ? tv?.video : S.play ? decks : null }
function padVolume (k) { const m = padSound(); if (!m) return false; m.muted = false; m.volume = nextVolume(m.volume, k); return true }

function padKey (k, to) {
  PAD.land = '' // a press after a search or home: focus on its start is no longer wanted (they ask again)
  if (PV.on && stirView() && padOnlyWakes(k)) return true
  const act = padAction(k, padCtx())
  if (!act) return false
  const [verb, arg] = act.split(':')
  if (verb === 'move') return padMove(arg)
  if (verb === 'blur-move') { document.activeElement?.blur(); return padMove(arg) }
  if (verb === 'caret') {
    const el = document.activeElement
    try { const at = Math.max(0, (el.selectionStart ?? 0) + (arg === 'left' ? -1 : 1)); el.setSelectionRange(at, at) } catch { /* already gone */ }
    return true
  }
  if (PAD_ACTIONS[act]) return PAD_ACTIONS[act](to)
  if (!KEY_ACTIONS[act]) return false
  if (!act.startsWith('read-')) { KEY_ACTIONS[act](); return true }
  document.body.classList.add('pad') // its ring in the reader (style.css)
  const said = KEY_ACTIONS[act]() // reader.js act: 'no' refused, 'edge' nothing to do
  return said === 'no' ? false : said === NOPE_EDGE ? said : true
}

// The whole value of the field, as the phone has it now: into the focused field, or the search box.
function padText (v) {
  const view = viewNow()
  let el = document.activeElement
  if (!fieldKind(padField(el))) { if (REFUSED_VIEWS.has(view)) return false; el = $('#q'); el.focus() }
  const f = padField(el)
  if (!padMayType({ view, padNo: f.padNo, kind: fieldKind(f) })) return false
  if (el.value === v) return true
  PAD.land = '' // a new query: the landing asked for the last one must not take focus out of the box
  el.value = v
  el.dispatchEvent(new Event('input', { bubbles: true }))
  return true
}

function padDo (s, m) {
  PAD.byRemote = true // until this computer's own key or pointer is used again
  PAD.acks.set(s.id, Math.max(PAD.acks.get(s.id) || 0, m.s ?? 0))
  let ok // true, NOPE_EDGE, or anything else for refused (padNope)
  padPresses = true
  try { ok = padCarry(m) } finally { padPresses = false }
  if (movedFocus(m, ok)) PAD.focusAt = Date.now()
  const no = padNope(m, ok)
  if (no) { s.send(no.msg); if (no.toast) toast(PAD_TEXT.refused) }
  padSend(true)
  clearTimeout(PAD.sendT); PAD.sendT = setTimeout(() => padSend(), 200) // the view redrawn after the press
}
/** Carries a remote's message out. -> as `ok` in padDo */
function padCarry (m) {
  let ok = true
  if (RM.at.open() && !padPastLayer(m)) ok = false
  // under an open book nothing is typed or searched: the words would land in the page behind it
  else if (readerKeys() && (m.t === 'text' || m.t === 'search' || m.t === 'submit')) ok = false
  else if (m.t === 'key') ok = padKey(m.k, m.to)
  else if (m.t === 'text') ok = padText(m.v)
  else if (m.t === 'search') { if (!fieldKind(padField(document.activeElement)) && !REFUSED_VIEWS.has(viewNow())) KEY_ACTIONS['focus-search']() }
  else if (m.t === 'submit') ok = PAD_ACTIONS.submit()
  else if (m.t === 'seek') {
    const v = padMedia()
    if (!theater.hidden && v) v.currentTime = seekTarget(m.to, v.duration)
    else if (S.play && bookNow() != null) seekBook(seekTarget(m.to, +dk.seek.max))
    else if (S.play) audio.currentTime = seekTarget(m.to, audio.duration)
    else ok = false
  } else if (m.t === 'vol') { const v = padSound(); if (v) { v.muted = false; v.volume = m.v } else ok = false } else if (m.t === 'go') ok = padGoTo(m.to)
  else if (m.t === 'sub') ok = padSub(m.i)
  else if (m.t === 'rate') ok = padRate(m.v)
  return ok
}

// A section of the strip (level 2): the page's own hash for that name (pad-tv padGo), never a route from the
// phone. Refused with a menu, a dialog or the player open; the full-screen dock steps aside. Focus lands on
// the section's start once it is drawn, as for home.
function padGoTo (to) {
  const ctx = padCtx()
  const hash = padGo(to, ctx)
  if (!hash) return false
  if (ctx.full) setFull(false)
  document.body.classList.add('pad')
  if ((location.hash || '#/') === hash) { padStart(padItems(), true); return true }
  PAD.land = parseRoute(hash).view
  location.hash = hash
  return true
}
// A subtitle track by its place in the list the phone was sent (subsOf), or -1 for none: the player's own tracks.
function padSub (i) {
  const v = !theater.hidden && tv?.video
  if (!v) return false
  const tracks = [...v.textTracks]
  const modes = subModes(i, tracks.length)
  if (!modes) return false
  tracks.forEach((t, j) => { t.mode = modes[j] })
  return true
}
// A speed, only one this page offered the phone (phoneRates): a book keeps it as its own, as the dock's select does.
function padRate (v) {
  if (!theater.hidden || !S.play || !rateOffered(v, padPlay()?.rates)) return false
  if (playingBook()) setBookRate(v); else setRate(v)
  return true
}

/* what the remotes are told */

// The playing item's picture for a remote: only a data: URL this page already holds and a remote may be shown
// (pad-wire artOk: JPEG, PNG or WebP, 64 KB at most), never an address. -> its id (artId), or ''.
function padPic (th) {
  const url = !th ? null : th.startsWith('data:') ? th : lib.cachedThumb(th)
  if (!url || !artOk(url)) return ''
  if (PAD.pic.url !== url) PAD.pic = { url, id: artId(url) }
  return PAD.pic.id
}
function padPlay () {
  const now = Date.now()
  // the player is open but its file is not there yet (the loader): still what plays, loading, so the phone
  // keeps its card and does not take the gap for a stop
  if (!theater.hidden && tv && !tv.video) {
    const e = lib.get(tv.hash); const f = e?.files?.[tv.idx]
    const { prev, next } = around(tv.hash, tv.idx)
    return playState({
      kind: 'video', title: $('#theater-title')?.textContent || '', sub: f?.m.show ? `S${f.m.season} E${f.m.episode}` : '', pos: 0, dur: 0, paused: true, loading: true,
      art: padPic(f?.th || e?.th), shape: 'poster', prev: !!prev, next: !!next, fill: theater.classList.contains('fill')
    }, now)
  }
  if (!theater.hidden && tv?.video) {
    const v = tv.video; const e = lib.get(tv.hash); const f = e?.files?.[tv.idx]
    const { prev, next } = around(tv.hash, tv.idx)
    return playState({
      kind: 'video', title: $('#theater-title')?.textContent || '', sub: f?.m.show ? `S${f.m.season} E${f.m.episode}` : '', pos: v.currentTime, dur: v.duration, paused: v.paused, rate: v.playbackRate, vol: v.volume, muted: v.muted,
      art: padPic(f?.th || e?.th), shape: 'poster', prev: !!prev, next: !!next, fill: theater.classList.contains('fill'), subs: subsOf(v.textTracks)
    }, now)
  }
  if (SB && (S.kept || onItsWay())) { // a song that is not there yet, or never will be: the phone can go past it; or one that came back
    const { h: hh, i } = songNow()
    const e = lib.get(hh); const f = e?.files?.[i]
    const place = S.kept && comePlace()
    return playState({
      kind: 'audio', title: f?.m.title || f?.p.split('/').pop() || '', sub: f?.m.artist || e?.n || '', pos: place?.at || 0, dur: place?.dur || 0, paused: true, loading: !place, vol: decks.volume, muted: decks.muted,
      art: padPic(SB.cover), prev: true, next: SB.next, ...modes()
    }, now)
  }
  if (!S.play) return null
  const e = lib.get(S.play.hash); const f = e?.files?.[S.play.idx]
  const book = dk?.book; const bt = bookNow()
  const title = book ? book.b.title : f?.m.title || f?.p.split('/').pop() || ''
  const sub = book ? (book.b.author !== UNKNOWN_AUTHOR ? book.b.author : '') : f?.m.artist || e?.n || ''
  const marks = book?.marks || []
  const n = marks.length > 1 ? (dk.mark >= 0 ? dk.mark : markAt(marks, book.at, playhead())) : -1
  return playState({
    kind: book ? 'book' : 'audio', title, sub, pos: bt ?? audio.currentTime, dur: bt != null ? +dk.seek.max : audio.duration, paused: audio.paused, rate: audio.playbackRate, vol: decks.volume, muted: decks.muted,
    art: padPic(dk?.cover), shape: 'square', prev: book ? marks.length > 1 : !!SB || !!dk?.prev, next: book ? marks.length > 1 : SB ? SB.next : !!dk?.next,
    chap: n >= 0 ? { i: n, n: marks.length, title: marks[n].title || '' } : null,
    rates: book ? phoneRates(audio.playbackRate) : [],
    ...(SB && modes())
  }, now)
}
function padFocusName (el) {
  if (!mayTell(el) || el === document.body || el === view) return ''
  return (el.getAttribute('aria-label') || el.title || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200)
}
function padState (s) {
  const a = document.activeElement
  const reading = readerKeys()
  const f = padField(a); const kind = reading ? null : fieldKind(f) // a book's fields are not the phone's to fill
  return {
    ack: PAD.acks.get(s.id) || 0,
    view: pageRoute().view,
    focus: PAD.focusAt && Date.now() - PAD.focusAt < FOCUS_IDLE_MS ? padFocusName(a) : '',
    typing: kind && { kind, label: mayTell(a) ? a.getAttribute('aria-label') || a.placeholder || '' : '', value: kind === 'secret' ? '' : a.value ?? a.textContent ?? '' },
    play: padPlay(),
    gesture: navigator.userActivation ? !navigator.userActivation.hasBeenActive && !!(padMedia()?.paused) : false,
    others: (PAD.host?.sessions() || []).filter(x => x.id !== s.id).map(padName),
    pivot: stripOf(pivotOf(pageRoute())),
    layer: layerOf(padCtx()),
    offer: !theater.hidden && !!tv?.upCard,
    book: reading ? RD.mounted?.told() : null
  }
}
// force: a heartbeat or an answer to a press (the ack moves); otherwise only a change is worth a message.
// A remote of level 2 also gets the playing item's picture, once per picture (pad-wire artParts).
function padSend (force = false) {
  for (const s of PAD.host?.sessions() || []) {
    const st = padState(s)
    if (!force && !stateChanged(PAD.last.get(s.id), st)) continue
    PAD.last.set(s.id, st)
    s.send(stateMessage(st))
    const id = st.play?.art
    if (s.f >= 2 && id && PAD.art.get(s.id) !== id && PAD.pic.id === id) {
      PAD.art.set(s.id, id)
      for (const part of artParts(id, PAD.pic.url) || []) s.send(part)
    }
  }
}
function padSoon () { if (PAD.host?.sessions().length) { clearTimeout(PAD.sendT); PAD.sendT = setTimeout(() => padSend(), 80) } }
for (const ev of ['play', 'pause', 'seeked', 'volumechange', 'ratechange', 'loadedmetadata', 'emptied']) {
  document.addEventListener(ev, padSoon, true) // the theater's video (media events do not bubble; capture reaches them)
  hear(ev, () => { if (ev !== 'volumechange' || !decks.fading) padSoon() }) // the dock's element is not in the document
}
for (const ev of ['focusin', 'focusout', 'hashchange']) addEventListener(ev, padSoon)
for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, e => { if (e.isTrusted) PAD.byRemote = false }, true)
// a mouse or a key here ends remote focus mode: the focus ring goes back to the page's own
for (const ev of ['pointermove', 'keydown']) addEventListener(ev, e => { if (e.isTrusted && document.body.classList.contains('pad')) document.body.classList.remove('pad') }, true)

/* ---- this device as a remote: the layer at #/remote ---- */
// Closing it, by ×, Escape, the back button or by going anywhere else in Mote, ends the connection: a device whose
// remote is closed controls nothing, and its screen may sleep. Opening it again connects to the Mote used last.
// What plays here plays on: the layer leaves the dock in reach (style.css .rlayer).

// remote/ is fetched on first use, never at start.
function remoteCss () {
  return (RM.css ??= new Promise((resolve, reject) => {
    const link = h('link', { rel: 'stylesheet', href: 'remote/remote.css' })
    link.onload = resolve
    link.onerror = () => { link.remove(); RM.css = null; reject(new Error('remote.css')) }
    document.head.append(link)
  }))
}

// What the layer covers cannot be reached by Tab or a screen reader either.
function fitRemote () {
  // the layers themselves are asked: on the way out of a book the address is still the book's
  const open = !rlayer.hidden; const book = !readerLayer.hidden; const full = (open && REMOTE_FULL.matches) || book
  document.body.classList.toggle('remote-open', open)
  for (const el of [$('#skip'), $('header.top')]) el.inert = full
  view.inert = full || FL.find.open // the search leaves the header and the dock
  dock.inert = (open && REMOTE_LOW.matches) || book
  rlayer.setAttribute('aria-modal', String(open && REMOTE_FULL.matches))
  if (open) rlayer.style.setProperty('--top-h', $('header.top').offsetHeight + 'px')
}
for (const q of [REMOTE_FULL, REMOTE_LOW]) q.addEventListener('change', fitRemote)

async function openRemote () {
  const mine = ++RM.turn
  if (!theater.hidden) closeTheater(false)
  if (dock.classList.contains('full')) setFull(false)
  shutPeers()
  RM.fresh = NAV.fresh && NAV.depth > 0 // the first entry of a visit has nothing of Mote's behind it
  const had = document.activeElement
  RM.opener = had && had !== document.body ? { el: had, k: focusKeyOf(had) } : null
  rlayer.replaceChildren(h('p', { class: 'rl-wait', role: 'status' }, 'opening…', h('button', { class: 'btn sec sm', type: 'button', onclick: leaveRemote }, 'close')))
  rlayer.hidden = false
  RM.watch ??= new ResizeObserver(fitRemote)
  RM.watch.observe($('header.top'))
  fitRemote()
  rlayer.focus({ preventScroll: true })
  let mountRemote
  try { [{ mountRemote }] = await Promise.all([import('../remote/remote.js'), remoteCss()]) } catch {
    if (mine === RM.turn) { toast(PAD_TEXT.noRemote, 'bad'); leaveRemote() }
    return
  }
  if (mine !== RM.turn) return // closed, or closed and opened again, while it loaded
  const want = RM.want; RM.want = {}
  RM.mounted = mountRemote(rlayer, { shell: 'app', own: ownRooms, onClose: leaveRemote, onChange: now => { if (mine === RM.turn) { RM.now = now; drawControls() } }, ...want })
}
// Opens the remote on one Mote ({ room }), or asking about a pairing link ({ pair }); one that is open goes there.
function remoteWith (want) {
  if (RM.mounted) {
    if (want.pair) { RM.mounted.ask(want.pair, want.sure); return } // its name field takes the focus
    RM.mounted.use(want.room); rlayer.focus({ preventScroll: true }); return
  }
  RM.want = want
  location.hash = href.remote()
}
// The room this Mote hosts, which it never controls itself.
function ownRooms () { if (!PAD.rec) padLoad(); return PAD.rec ? [PAD.rec.room] : [] }

function shutRemote () {
  if (rlayer.hidden) return
  RM.turn++
  RM.mounted?.close(); RM.mounted = null; RM.want = {}; RM.now = {}
  drawControls()
  const inside = rlayer.contains(document.activeElement) || document.activeElement === document.body
  rlayer.hidden = true; rlayer.replaceChildren()
  RM.watch.disconnect()
  fitRemote()
  const from = RM.opener; RM.opener = null
  if (!inside) return
  const el = from && (from.el.isConnected ? from.el : from.k && byFocusKey(from.k))
  if (el) el.focus({ preventScroll: true }); else view.focus({ preventScroll: true })
}
// Closed from inside: the address goes back to the page's.
function leaveRemote () {
  shutRemote()
  if (parseRoute(location.hash).view !== 'remote') return
  if (layerExit(RM) === 'back') { history.back(); return }
  history.replaceState(history.state, '', location.pathname + location.search + pageHash())
  route()
}
// Whose keys are they (keys.js)? A click on plain ground in the layer leaves the focus on the layer itself.
function remoteKeys (el) { return rlayer.hidden ? null : REMOTE_FULL.matches || rlayer.contains(el) ? 'in' : el === document.body ? 'none' : 'out' }

/* ---- a book open to be read: the layer at #/read/<hash>/<index> (reader.js) ---- */
// It opens when all of the file is here, and keeps its torrent while it is open. What plays plays on under it.

function readerKeys () { return RD.at.open() ? { controls: !RD.mounted || RD.mounted.controlled() } : null }
function readSaid (hash, idx) { return readLine(bookMarks.read({ b: hash, i: idx })) }
function paintReads () { for (const el of view.querySelectorAll('[data-book]')) { const [hash, idx] = el.dataset.book.split(':'); setText(el, readSaid(hash, +idx)) } }

/**
 * Has all of a book's file brought here. -> { way(): how far it is, as reading.js wayWords asks, with `whole` and `fail`; file():
 * the torrent's file; stop() }. Through the bridge the file is warmed; where nothing is kept on a disk, it is read once.
 */
function fetchBook (hash, idx, known) {
  const over = new AbortController()
  const mine = { fail: null, asked: null, since: Date.now() }
  const file = () => { const t = S.live.get(hash); return t?.ready ? t.files[idx] : null }
  const whole = () => engine.mode === 'bridge' ? !!fileCache(hash, idx)?.ready : file()?.progress === 1
  async function drain (f) {
    for (let at = 0; at < f.length && !over.signal.aborted; at += 1 << 20) {
      const want = Math.min(1 << 20, f.length - at)
      if ((await readRange(f, at, at + want - 1, 600000, over.signal)).length < want) return
    }
    mine.read = true
  }
  ;(async () => {
    try {
      // a book kept here from before needs no torrent at all (never with a bridge, which has its own disk)
      if (known && engine.mode !== 'bridge') mine.kept = await keptBooks.get(hash, idx, { path: known.p, size: known.l })
      if (over.signal.aborted || mine.kept) return
      const t = await connect(hash)
      await whenReady(t)
      if (over.signal.aborted) return
      const f = t.files[idx]
      if (!f) { mine.fail = 'That file isn\u2019t in this torrent.'; return }
      if (whole()) return
      const mode = fileCache(hash, idx)?.mode
      if (engine.mode !== 'bridge' || controls() !== 'controls') await drain(f)
      else if (mode !== 'keep' && mode !== 'warm') { mine.asked = mode || 'stream'; await setMode(hash, idx, 'warm') }
    } catch (err) {
      if (!over.signal.aborted) mine.fail = err.held ? err.message : gateClosed()?.text ?? 'Could not connect: ' + (err.message || err)
    }
  })()
  return {
    file,
    kept: () => mine.kept ?? null,
    way () {
      if (mine.kept) return { whole: true, fail: null, size: mine.kept.length, have: mine.kept.length, peers: 0, waited: 0, held: null, net: null }
      const t = S.live.get(hash); const f = file(); const now = Date.now()
      const fs = engine.mode === 'bridge' ? fileCache(hash, idx) : null
      const row = netOf(hash) ? dlRow(hash, idx) : null
      const size = f?.length || lengthAt(hash, idx)
      const done = whole() || !!mine.read
      if (fs && !done && now - C.at > 1000) refreshCache()
      return {
        whole: done && !!f,
        fail: mine.fail,
        size,
        have: done ? size : Math.max(f?.downloaded || 0, fs?.have || 0),
        ...peersFor(hash, t?.numPeers || liveOf(hash)?.peers || 0),
        waited: (now - mine.since) / 1000,
        held: gateClosed()?.text ?? null,
        net: netOf(hash) ? { state: row?.status === 'queued' ? 'line' : row?.status === 'failed' ? 'stopped' : 'coming', place: row?.place } : null
      }
    },
    /** Nobody waits for it any more: what was asked for this book alone is taken back. */
    stop () {
      if (over.signal.aborted) return
      over.abort()
      if (mine.asked && !whole()) setMode(hash, idx, mine.asked)
    }
  }
}
// A book that stands in the reader without a bridge is kept for the next visit (keptbooks.js) -> the line to say, or nothing.
async function keepOpened (hash, idx, fetch, title) {
  const f = fetch?.file()
  if (engine.mode === 'bridge' || !f || fetch.kept()) return
  const said = await keptBooks.keep({
    h: hash, i: idx, path: f.path, size: f.length, title,
    alive: h => lib.has(h) && engine.mode !== 'bridge',
    read: () => readRange(f, 0, f.length - 1, 600000)
  })
  return said === 'too-large' ? KEPT_TEXT.large : undefined
}
// One book comes while the user does something else (**go on browsing**): said once it is here.
function bookComes (b) {
  RD.fetching?.fetch.stop()
  RD.fetching = b
  clearInterval(b.timer)
  b.timer = setInterval(() => {
    const w = b.fetch.way()
    if (!w.whole && !w.fail) return
    clearInterval(b.timer)
    if (RD.fetching === b) RD.fetching = null
    gc(true)
    if (w.fail) toast(w.fail, 'bad'); else toast(READ_TEXT.here(b.title), '', { label: 'read', stay: true, run: () => { started(b.hash, b.idx); location.hash = href.read(b.hash, b.idx) } })
  }, 2000)
}

async function openReader ({ hash, idx }) {
  const k = key(hash, idx)
  if (RD.key === k) return
  if (RD.key) endReader()
  const mine = ++RD.turn
  adoptRemote(hash)
  const why = refusedNew(hash) ? '' : notFetched(hash) || (chosenNet(hash, idx) ? null : NET_TEXT.press)
  if (why != null) { if (why) toast(why); return leaveReader() }
  if (meetsChoice(() => { location.hash = href.read(hash, idx) }, true, pageHash())) return leaveReader()
  if (!theater.hidden) closeTheater(false)
  if (dock.classList.contains('full')) setFull(false)
  shutPeers()
  Object.assign(RD, { key: k, hash, idx, fresh: NAV.fresh && NAV.depth > 0, under: document.title })
  const had = document.activeElement
  if (readerLayer.hidden) RD.opener = had && had !== document.body ? { el: had, k: focusKeyOf(had) } : null
  readerLayer.hidden = false
  document.body.classList.add('reading')
  fitRemote()
  readerLayer.focus({ preventScroll: true })
  if (!lib.has(hash)) lib.upsert(hash, {})
  lib.touch(hash)
  const e = (lib.get(hash)?.partial ? await lib.loadDetail(hash) : lib.get(hash)) ?? {}
  let mountReader
  try { ({ mountReader } = await import('./reader.js')) } catch { if (mine === RD.turn) { toast(READ_TEXT.failed, 'bad'); leaveReader() } return }
  if (mine !== RD.turn) return
  // a link to a torrent this library does not have yet: its names and sizes come with its details
  const known = e.files?.[idx]
  const file = {
    hash,
    idx,
    get name () { return (RD.fetch?.file()?.path ?? known?.p ?? '').split('/').pop() || 'book' },
    get ext () { return extOf(this.name) },
    get title () { return this.name.replace(/\.[a-z0-9]{1,5}$/i, '') },
    get torrent () { return e.n || S.live.get(hash)?.name || '' },
    get size () { return known?.l || RD.fetch?.file()?.length || 0 }
  }
  const take = RD.fetching?.hash === hash && RD.fetching.idx === idx ? RD.fetching : null // it was coming already
  if (take) { clearInterval(take.timer); RD.fetching = null }
  RD.fetch = take?.fetch ?? null
  const pageOfBook = () => { const hit = cat().byRef.get(k); return hit?.kind === 'book' ? href.book(hit.item.id) : null }
  const leaveFor = to => { leaveReader(); setTimeout(() => { location.hash = to }, 60) } // the way back first
  RD.mounted = mountReader(readerLayer, {
    file,
    start: () => { if (!RD.fetch || RD.fetch.way().fail) { RD.fetch?.stop(); RD.fetch = fetchBook(hash, idx, known) } updateViewing() },
    way: () => RD.fetch.way(),
    read: (start, length, signal) => { const held = RD.fetch.kept(); if (held) return Promise.resolve(held.slice(start, start + length)); const file = RD.fetch.file(); return file ? readRange(file, start, start + length - 1, 60000, signal) : Promise.reject(new Error('the torrent is gone')) },
    marks: bookMarks,
    drafts: noteDrafts,
    saveMarks: known => { const t = bookMarks.read({ b: hash, i: idx }); saveMarks([{ b: hash, i: idx, ti: t?.ti || file.title, au: t?.au, facts: known }]) },
    texts: RD.texts,
    sign: RD.sign,
    digest: globalThis.crypto?.subtle ? bytes => crypto.subtle.digest('SHA-256', bytes) : undefined,
    told: () => !!lib.pref('readhint'),
    tell: () => lib.setPref('readhint', 1),
    vertical: () => { const was = lib.pref('readlines'); lib.setPref('readlines', 1); return !!was },
    memory: !bookMarks.durable,
    get again () { return engine.mode !== 'bridge' && keptBooks.on ? (file.size > KEPT_ROOM ? KEPT_TEXT.large : KEPT_TEXT.again) : '' },
    opened: title => keepOpened(hash, idx, RD.fetch, title),
    crashed: RD.broke === k,
    prefs: {
      read: () => lib.pref('read'),
      write: text => lib.setPref('read', text || null),
      lay: () => hasOwnLayout(lib.pref('readlay'), hash, idx),
      setLay: on => lib.setPref('readlay', keepOwnLayout(lib.pref('readlay'), hash, idx, on) || null),
      speed: () => lib.pref('readSpeed'),
      setSpeed: n => lib.setPref('readSpeed', n)
    },
    wake: navigator.wakeLock ? () => navigator.wakeLock.request('screen') : undefined,
    screen: document.fullscreenEnabled
      ? { is: () => !!document.fullscreenElement, toggle: () => { const p = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(); RD.full = !document.fullscreenElement; p?.catch?.(() => {}) } }
      : null,
    moved: () => padSoon(),
    view: { width: () => readerLayer.clientWidth, height: () => readerLayer.clientHeight, still: () => matchMedia('(prefers-reduced-motion: reduce)').matches },
    // a key pressed while the book's own words have the focus is the page's all the same
    onKey: ({ key, shiftKey, ctrlKey, altKey, metaKey }) => { const ev = new KeyboardEvent('keydown', { key, shiftKey, ctrlKey, altKey, metaKey, bubbles: true, cancelable: true }); readerLayer.dispatchEvent(ev); return ev.defaultPrevented },
    close: () => leaveReader(),
    browse: () => { const { fetch } = RD; const { title } = file; RD.fetch = null; bookComes({ hash, idx, title, fetch }); leaveReader() },
    // a file of a book in the library: its page there is the better place
    showFile: () => leaveFor(pageOfBook() ?? href.torrent(hash)),
    fileWords: pageOfBook() && 'the book\u2019s page',
    saveCopy: () => saveFile(hash, idx),
    copy: text => navigator.clipboard.writeText(text).then(() => true, () => false),
    site: location.hostname,
    listen: soundFor(hash, idx),
    onTitle: text => { document.title = text + ' \u00b7 Mote' },
    onPlace: () => { RD.rev++ },
    lost: (text, act) => toast(text, 'bad', act ? { ...act, stay: true } : null)
  })
  // a share link's place (handleShare) waits until the book stands there, also while it is still coming
  const linked = S.start.get(k)
  if (RD.mark?.k === k) RD.mounted.openAt(RD.mark.c)
  else if (linked) RD.mounted.openAt(linked, { link: true, done: () => S.start.delete(k) })
  RD.mark = null
  RD.broke = null; RD.arrive = null
  RD.watch ??= new ResizeObserver(() => RD.mounted?.fit())
  RD.watch.observe(readerLayer)
}
function endReader () {
  RD.turn++
  if (RD.key) kept.facts.delete(RD.key) // it may know more now
  RD.mounted?.destroy(); RD.mounted = null
  RD.fetch?.stop()
  if (RD.full && document.fullscreenElement) document.exitFullscreen().catch(() => {}) // what the reader asked for ends with it
  Object.assign(RD, { key: null, hash: null, idx: null, fetch: null, full: false })
  padSoon()
}
function shutReader () {
  if (readerLayer.hidden) return
  endReader()
  RD.watch?.disconnect()
  readerLayer.hidden = true; readerLayer.replaceChildren()
  document.body.classList.remove('reading')
  fitRemote()
  if (RD.under) document.title = RD.under
  paintReads()
  refreshSection()
  gc()
  updateViewing()
  const from = RD.opener; RD.opener = null
  const el = from && (from.el.isConnected ? from.el : from.k && byFocusKey(from.k))
  if (el) el.focus({ preventScroll: true }); else view.focus({ preventScroll: true })
}
// Closed from inside: the address goes back to the page's.
function leaveReader () {
  const fresh = RD.key ? RD.fresh : NAV.fresh && NAV.depth > 0
  shutReader()
  if (parseRoute(location.hash).view !== 'read') return
  if (layerExit({ fresh }) === 'back') { history.back(); return }
  history.replaceState(history.state, '', location.pathname + location.search + pageHash())
  route()
}

/* the remotes pane (#/devices/remotes) */

// Why a phone may not get through (pad-tv hostTrouble), in the pane and in the open pairing dialog. Drawn in
// place: a redraw of the pane would take the focus with it.
function padSay (el) {
  const t = hostTrouble({ reach: PAD.reach, trouble: PAD.trouble, now: Date.now() })
  el.hidden = !t; el.removeAttribute('aria-live')
  el.replaceChildren(...(t ? [h('p', {}, t.text, ' ', t.note, ' ', docsLink('what to check', 'remotes', 'when-it-will-not-connect')), t.detail && h('p', { class: 'small' }, t.detail)].filter(Boolean) : []))
  return el
}
// -> is anything of it on screen?
function padSays () {
  let shown = false
  for (const el of PAD.says) if (el.isConnected) { padSay(el); shown ||= !el.hidden } else PAD.says.delete(el)
  if (shown) padAge.arm()
  return shown
}
function padSayBox () { const el = h('div', { class: 'notice padsay', role: 'status' }); PAD.says.add(el); padAge.arm(); return padSay(el) }

function remotesPane () {
  if (!remoteAble(window)) return [h('p', { class: 'quietline' }, PAD_TEXT.insecure)]
  if (!padOk()) return [h('section', { class: 'dsec', data: { pad: 'no' } }, h('h2', {}, PAD_TEXT.title), controlsBox(), h('h3', {}, PAD_TEXT.paired), h('p', {}, PAD_TEXT.noHost))]
  padLoad()
  const pads = PAD.rec?.pads || []
  const live = new Set((PAD.host?.sessions() || []).map(s => s.id))
  const now = Date.now()
  return [h('section', { class: 'dsec', data: { pad: 'no' } }, h('h2', {}, PAD_TEXT.title),
    controlsBox(),
    h('h3', {}, PAD_TEXT.paired),
    h('p', {}, pads.length ? PAD_TEXT.intro : [PAD_TEXT.off, ' ', PAD_TEXT.intro]),
    padSayBox(),
    pads.length > 0 && h('div', { class: 'list' }, pads.map(p => {
      const line = padLine(p, live.has(p.id), now); const name = p.name || PAD_TEXT.unnamed
      return h('div', { class: 'row' },
        h('div', { class: 'ficon' }, icon('device')),
        h('div', { class: 'rmain' }, h('span', { class: 'rt' }, name), h('div', { class: 'rs' }, h('span', {}, h('span', { class: 'dot ' + line.dot, 'aria-hidden': 'true' }), ' ', line.text))),
        h('div', { class: 'ract' },
          p.inst && h('button', { class: 'btn sec sm', type: 'button', data: { k: 'pr:' + p.id }, 'aria-label': `Rename ${name}`, onclick: () => askRenamePad(p) }, 'rename'),
          h('button', { class: 'link danger', type: 'button', data: { k: 'pd:' + p.id }, 'aria-label': `Remove ${name}`, onclick: () => askRemovePad(p) }, 'remove')))
    })),
    meetRow(),
    h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', data: { k: 'pad-new' }, onclick: pairPad }, PAD_TEXT.pair)))]
}

/* the Motes this device is a remote of: in the pane, and in the header's mark */

// Read each time: the remote, here or in another window, writes it (pad-pair.js readPhone).
function phoneRec () { try { return readPhone(localStorage.getItem(PHONE_STORE)) || checkPhone(null) } catch { return checkPhone(null) } }
function motesControlled () { return remoteAble(window) ? controlled({ rec: phoneRec(), own: ownRooms(), now: RM.now }) : [] }
function drawControls () {
  header({ control: controlMark(motesControlled()) })
  if (RM.list?.isConnected) drawControlList()
}
function controlsBox () {
  RM.list = h('div', { class: 'list' })
  drawControlList()
  if (!RM.form?.isConnected) RM.form = controlsForm() // a redraw keeps the form as it stands: a link being typed, its caret
  return h('div', {}, h('h3', { tabindex: '-1', data: { k: 'controls' } }, PAD_TEXT.controls), RM.list, h('p', {}, PAD_TEXT.control, stepLine(PAD_TEXT.controlStep)), RM.form)
}
function controlsForm () {
  return h('form', { class: 'omni', onsubmit: ev => { ev.preventDefault(); const i = ev.target.l; const pair = parsePair(i.value); if (!pair) { toast(PAD_TEXT.linkBad, 'bad'); return } i.value = ''; remoteWith({ pair }) } },
    h('input', { type: 'text', name: 'l', placeholder: PAD_TEXT.linkField, 'aria-label': PAD_TEXT.linkField, autocomplete: 'off', spellcheck: 'false', data: { k: 'remote-link' } }),
    h('button', { class: 'btn', type: 'submit' }, PAD_TEXT.linkPair))
}
// Drawn in place, so that a link being typed below it stays. A row that went hands the focus on (rowFocus).
function drawControlList () {
  const box = RM.list; const list = motesControlled(); const had = box.contains(document.activeElement) && focusKeyOf(document.activeElement)
  const was = [...box.querySelectorAll('[data-k^="cf:"]')].map(b => b.dataset.k.slice(3))
  box.hidden = !list.length
  box.replaceChildren(...list.map(t => {
    const line = controlLine(t, Date.now()); const name = t.name || 'Mote'
    return h('div', { class: 'row' },
      h('div', { class: 'ficon' }, icon('device')),
      h('div', { class: 'rmain' }, h('span', { class: 'rt' }, name), h('div', { class: 'rs' }, h('span', {}, h('span', { class: 'dot ' + line.dot, 'aria-hidden': 'true' }), ' ', line.text))),
      h('div', { class: 'ract' },
        h('button', { class: 'btn sec sm', type: 'button', data: { k: 'co:' + t.id }, 'aria-label': `Open the remote for ${name}`, onclick: () => remoteWith({ room: t.room }) }, PAD_TEXT.openRemote),
        h('button', { class: 'link danger', type: 'button', data: { k: 'cf:' + t.id }, 'aria-label': `Forget ${name}`, onclick: () => askForgetMote(t) }, PAD_TEXT.forget)))
  }))
  if (had) byFocusKey('k:' + rowFocus(had.slice(2), was, list.map(t => t.id)))?.focus({ preventScroll: true })
}
function askForgetMote (t) {
  confirmBox(PAD_TEXT.forgetAsk(t.name || 'this Mote'), [h('p', {}, PAD_TEXT.forgetBody, stepLine(PAD_TEXT.forgetStep(t.name, phoneRec().name)))], [{
    label: PAD_TEXT.forget,
    danger: true,
    run: () => {
      if (RM.mounted) { RM.mounted.forget(t.room); return }
      try { localStorage.setItem(PHONE_STORE, JSON.stringify(forgetTv(phoneRec(), t.room))) } catch { toast(PAD_TEXT.unsaved, 'bad') }
      drawControls()
    }
  }])
}

async function pairPad () {
  let full = false
  const at = await meetHint()
  const next = await padUpdate(r => { const n = addPad(r || newHost(), newPad(), Date.now()); full = !n; return n })
  if (full) { toast(PAD_TEXT.full(MAX_PADS), 'bad'); return }
  if (!next) return
  const p = next.pads.at(-1)
  const link = pairLink(remoteBase(linkBase(location, C.state?.site)), { room: next.room, id: p.id, key: p.key, h: at })
  padHostSync()
  const qr = encodeQr(link)
  const w = qr.size + 8
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  for (const [k, v] of Object.entries({ viewBox: `0 0 ${w} ${w}`, class: 'qr padqr', role: 'img', 'aria-label': 'QR code of the pairing link', 'shape-rendering': 'crispEdges' })) svg.setAttribute(k, v)
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', svgPath(qr)); svg.append(path)
  const send = navigator.share && h('button', { class: 'btn sm sec', type: 'button', onclick: () => navigator.share({ url: link }).catch(() => {}) }, 'send link')
  const close = modal(h('h3', {}, PAD_TEXT.pair), svg, h('p', { class: 'mono qrlink' }, link), h('p', {}, stepLine(PAD_TEXT.qrStep)), h('p', {}, PAD_TEXT.qr), padSayBox(),
    h('div', { class: 'foot', data: { pad: 'no' } }, h('span', {}), h('span', { class: 'acts' },
      h('button', { class: 'btn sm sec', type: 'button', onclick: () => close() }, 'close'),
      send,
      h('button', { class: 'btn sm', type: 'button', onclick: () => copyText(link, BTEXT.linkCopied) }, 'copy link'))))
  PAD.waitClose = () => { PAD.waitClose = null; close() }
  $('#modal').firstElementChild?.addEventListener('closed', () => { PAD.waitClose = null; showBridges({ quiet: true }) })
  showBridges({ quiet: true })
}

function askRemovePad (p) {
  confirmBox(PAD_TEXT.removeAsk(p.name || PAD_TEXT.unnamed), [h('p', {}, PAD_TEXT.removeBody)], [{
    label: 'remove',
    danger: true,
    run: async () => {
      if (!await padUpdate(r => dropPad(r, p.id))) return
      // told while it is still connected: with no remote left this page stops listening, and could not tell it later
      PAD.host?.sessions().find(s => s.id === p.id)?.send({ t: 'no', why: 'gone' })
      PAD.host?.kick(p.id)
      padHostSync(); showBridges({ quiet: true })
    }
  }])
}

function askRenamePad (p) {
  const input = h('input', { type: 'text', value: p.name, maxlength: PAD_MAX_NAME, placeholder: PAD_TEXT.unnamed, autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Name' })
  confirmBox(PAD_TEXT.renameAsk, [input], [{
    label: 'rename',
    run: async () => { if (await padUpdate(r => renamePad(r, p.id, input.value))) showBridges({ quiet: true }) }
  }])
}

padLoad()
padHostSync()
drawControls()
addEventListener('storage', e => { if (e.key === PHONE_STORE || e.key === null) drawControls() }) // paired, renamed or forgotten in the remote's own window
// another tab paired or removed a remote: this one follows (and may be the one holding the lock)
if (pageRoute().tab === 'remotes') showBridges({ quiet: true }) // drawn at boot before the badge existed
addEventListener('storage', e => { if (e.key === PAD_STORE) { padLoad(); for (const s of PAD.host?.sessions() || []) if (!PAD.rec?.pads.some(p => p.id === s.id)) PAD.host.kick(s.id); padHostSync() } })

// expose for debugging
window.__mote = { S, lib, engine, sync, tv: () => tv, peek: peekStats }
if (navigator.webdriver) window.__mote.PL = PL // the plugin host only for automated browser checks
if (navigator.webdriver) window.__mote.sources = { list: librarySources, filter: setLibraryFilter, ask: askListing } // likewise
if (navigator.webdriver) window.__mote.offerNext = () => tv && offerNext(tv) // the up-next card without a video that ends
if (navigator.webdriver) window.__mote.dock = () => ({ audio, conv: dc }) // the dock's element and its converter
if (navigator.webdriver) window.__mote.header = header // the header's states, without a bridge or a phone
