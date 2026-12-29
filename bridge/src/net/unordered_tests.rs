// The layer with a network of the other shape: no account, no search, a list of its own to walk through, files that can be read from
// any place and that have check values. All in memory; what is tested is that the layer needs nothing new for it.

use super::driver::*;
use super::drivers::example::Example;
use super::facts::*;
use super::handles::Asker;
use super::layer::*;
use super::tests::{beating, folder, some, until};
use super::Remote;
use crate::cache::Mode;
use crate::egress::Gate;
use crate::testnet::flac;
use serde_json::{json, Value};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::sync::Notify;

const SIZE: usize = 24 << 20;

pub(super) struct Plain {
    facts: &'static Facts,
    pub bytes: Vec<u8>,
    check: [u8; 32],
    /// Where each transfer began.
    pub opened: Mutex<Vec<u64>>,
    /// Sent with a wrong byte so often.
    pub spoil: Mutex<u32>,
    /// Of each transfer only so much, then it waits.
    pub most: Mutex<usize>,
    /// A transfer waits for this before its question goes out, and then for ever.
    pub asks: Mutex<Option<Arc<Notify>>>,
}

impl Driver for Plain {
    fn facts(&self) -> &'static Facts {
        self.facts
    }
    fn start(&self, account: Option<Login>, _gate: NetGate, up: Up) -> BoxFut<'_, NetErr> {
        Box::pin(async move {
            assert!(account.is_none());
            up.say(Said::Ready);
            std::future::pending().await
        })
    }
    fn browse(&self, at: &Place, out: Rows<Entry>) -> BoxFut<'_, Result<(), NetErr>> {
        let (source, dir) = ("store.example.org".to_string(), "/films/one".to_string());
        if *at == Place::Top {
            out.push(Entry::Folder {
                source,
                folder: dir,
                files: Some(1),
            });
        } else {
            let file = Remote {
                source,
                folder: dir,
                name: "a film.mkv".into(),
                size: self.bytes.len() as u64,
                raw: None,
                check: Some(self.check),
            };
            out.push(Entry::File(Found {
                file,
                audio: Default::default(),
                free: None,
                speed: None,
                queue: None,
            }));
        }
        Box::pin(async { Ok(()) })
    }
    fn open(&self, _: &Remote, from: u64, ev: Events) -> BoxFut<'_, Result<Incoming, NetErr>> {
        self.opened.lock().unwrap().push(from);
        if let Some(go) = self.asks.lock().unwrap().clone() {
            return Box::pin(async move {
                go.notified().await;
                ev.say(Turn::Asked);
                std::future::pending().await
            });
        }
        let mut b = self.bytes[from as usize..].to_vec();
        let mut spoil = self.spoil.lock().unwrap();
        if *spoil > 0 {
            *spoil -= 1;
            let end = b.len() - 1;
            b[end] ^= 1;
        }
        let most = (*self.most.lock().unwrap()).min(b.len());
        let hangs = most < b.len();
        b.truncate(most);
        let size = self.bytes.len() as u64;
        Box::pin(async move {
            let (mut to, body) = tokio::io::duplex(1 << 20);
            tokio::spawn(async move {
                let _ = tokio::io::AsyncWriteExt::write_all(&mut to, &b).await;
                if hangs {
                    std::future::pending::<()>().await;
                }
            });
            Ok(Incoming {
                size,
                body: Box::new(body),
            })
        })
    }
}

pub(super) struct Kit {
    pub net: Arc<Net>,
    pub driver: Arc<Plain>,
    pub dir: std::path::PathBuf,
    beat: tokio::task::JoinHandle<()>,
}

impl Drop for Kit {
    fn drop(&mut self) {
        self.beat.abort();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

pub(super) async fn kit(size: usize) -> Kit {
    let mut f = *Example::new(([127, 0, 0, 1], 9).into()).facts();
    f.id = "plain";
    (f.can, f.kinds) = (&[Can::Browse], &[Kind::Film]);
    (f.sources, f.account, f.name_form) = (Sources::Servers, AccountKind::None, None);
    (f.ordered, f.checks, f.clear_login) = (false, true, false);
    let bytes = flac(size, 9);
    let sum = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, &bytes);
    let driver = Arc::new(Plain {
        facts: Box::leak(Box::new(f)),
        check: sum.as_ref().try_into().unwrap(),
        bytes,
        opened: Mutex::default(),
        spoil: Mutex::default(),
        most: Mutex::new(usize::MAX),
        asks: Mutex::default(),
    });
    let (dir, gate) = (folder(), Gate::direct(&Default::default()));
    let places = Places {
        cache: dir.join("cache"),
        keep: dir.join("keep"),
        data: Some(dir.join("data")),
    };
    let slot = Slot {
        driver: driver.clone(),
        login: None,
    };
    let net = Net::new(vec![slot], gate, places);
    let beat = beating(&net, &Arc::default());
    net.turn(0, true);
    until("ready", || net.json()["networks"][0]["state"] == "ready").await;
    Kit {
        net,
        driver,
        dir,
        beat,
    }
}

impl Kit {
    pub async fn film(&self, mode: Mode) -> String {
        let me = Asker::default;
        assert_eq!(
            self.net.search(0, me(), "a film".into(), false),
            Err(No(400, "no-search", None))
        );
        let top = self.net.browse(me(), Err(0), None).await.unwrap();
        assert_eq!(top["name"], "");
        let at = top["folders"][0]["folder"].as_str().unwrap();
        let v = self.net.browse(me(), Ok(at), None).await.unwrap();
        assert_eq!(v["files"][0]["checked"], true);
        let ask = Ask::Handles {
            who: me(),
            folder: Some(at.into()),
            files: vec![],
            count: 1,
            size: self.driver.bytes.len() as u64,
        };
        let v = self.net.make(ask, mode, u64::MAX).await.unwrap();
        v["infoHash"].as_str().unwrap().into()
    }
    pub fn file(&self, h: &str) -> Value {
        self.net.item_json(h).unwrap()["files"][0].clone()
    }
}

#[tokio::test]
async fn a_jump_forward_gets_a_transfer_of_its_own() {
    let k = kit(SIZE).await;
    *k.driver.most.lock().unwrap() = 1 << 20;
    let h = k.film(Mode::Stream).await;
    let mut start = k.net.read(&h, 0, 0, true).unwrap();
    assert_eq!(start.read_u8().await.unwrap(), b'f');
    let far = (SIZE - 1000) as u64;
    let mut end = Vec::new();
    let mut r = k.net.read(&h, 0, far, true).unwrap();
    r.read_to_end(&mut end).await.unwrap();
    assert!(end == k.driver.bytes[SIZE - 1000..]);
    assert_eq!(*k.driver.opened.lock().unwrap(), [0, far]);
    until("the first part", || k.file(&h)["have"] == (1 << 20) + 1000).await;
    let v = k.net.have(&h, 0).unwrap();
    let want = serde_json::json!([[0, 1 << 20], [SIZE - 1000, SIZE]]);
    assert_eq!(v["ranges"], want);
}

#[tokio::test]
async fn a_wrong_check_value_is_thrown_away_once() {
    let k = kit(1 << 20).await;
    *k.driver.spoil.lock().unwrap() = 1;
    let h = k.film(Mode::Warm).await;
    until("whole", || k.file(&h)["complete"] == true).await;
    assert_eq!(k.driver.opened.lock().unwrap().len(), 2);
    let at = k.dir.join("cache").join(&h).join("0.part");
    assert!(std::fs::read(at).unwrap() == k.driver.bytes);

    let k = kit(1 << 20).await;
    *k.driver.spoil.lock().unwrap() = 9;
    let h = k.film(Mode::Warm).await;
    let row = || k.net.downloads().0.first().map(|r| r["files"][0].clone());
    until("failed", || {
        row().is_some_and(|r| r["status"] == "failed" && r["why"] == "changed")
    })
    .await;
    assert_eq!(k.file(&h)["have"], 0);
    some().await;
    assert_eq!(k.driver.opened.lock().unwrap().len(), 2);
    let r = tokio::time::timeout(Duration::from_secs(1), async {
        k.net.read(&h, 0, 0, false).unwrap().read_u8().await
    });
    assert!(
        r.await.unwrap().is_err(),
        "a read says so and does not wait"
    );
}

/// What a start after a crash at this moment would find of the only file.
fn after_a_crash(k: &Kit, h: &str) -> Value {
    let to = folder();
    let (from, there) = (k.dir.join("cache").join(h), to.join("cache").join(h));
    std::fs::create_dir_all(&there).unwrap();
    for f in ["item.json", "0.part"] {
        // the part may not be there
        let _ = std::fs::copy(from.join(f), there.join(f));
    }
    let places = Places {
        cache: to.join("cache"),
        keep: to.join("keep"),
        data: Some(to.join("data")),
    };
    let net = Net::new(Vec::new(), Gate::direct(&Default::default()), places);
    net.item_json(h).unwrap()["files"][0].clone()
}

/// The end of a part that was begun anew makes it as long as the old one: the old record must be gone by then.
#[tokio::test]
async fn an_evicted_file_is_not_fetched_before_its_record_says_so() {
    let k = kit(SIZE).await;
    let h = k.film(Mode::Warm).await;
    until("whole", || k.file(&h)["complete"] == true).await;
    k.net.set_mode(&h, None, Mode::Stream, u64::MAX).unwrap();
    *k.driver.most.lock().unwrap() = 1 << 20;
    let opened = || k.driver.opened.lock().unwrap().len();
    // whole a moment before its look has ended, and until then it is in use
    until("free", || !k.net.sizes(&|_, _| false)[0].3).await;
    let saves = k.net.no_saves();
    assert!(k.net.evict(&h, &|_, _| false));
    let far = (SIZE - 1000) as u64;
    let mut r = k.net.read(&h, 0, far, true).unwrap();
    let mut end = vec![0; 1000];
    let early = tokio::time::timeout(Duration::from_secs(1), r.read_exact(&mut end)).await;
    assert!(early.is_err(), "it was fetched already");
    assert_eq!(opened(), 1);
    assert_eq!(after_a_crash(&k, &h)["have"], 0);
    drop(saves);
    // before the 30 s after which a save that failed is tried again: nothing waits for a timer
    let r = tokio::time::timeout(Duration::from_secs(25), r.read_exact(&mut end)).await;
    r.unwrap().unwrap();
    assert!(end == k.driver.bytes[SIZE - 1000..]);
    let v = after_a_crash(&k, &h);
    assert!(v["have"].as_u64().unwrap() <= (1 << 20) + 1000);
    assert_eq!(v["complete"], false);
}

#[tokio::test]
async fn a_record_that_cannot_be_written_is_tried_again_before_the_fetch() {
    let k = kit(1 << 20).await;
    let h = k.film(Mode::Warm).await;
    until("whole", || k.file(&h)["complete"] == true).await;
    k.net.set_mode(&h, None, Mode::Stream, u64::MAX).unwrap();
    let block = k.dir.join("cache").join(&h).join("item.tmp");
    std::fs::create_dir(&block).unwrap();
    until("evicted", || k.net.evict(&h, &|_, _| false)).await;
    let mut r = k.net.read(&h, 0, 0, true).unwrap();
    until("not written", || {
        k.net.unwritten.load(Ordering::Relaxed) > 0
    })
    .await;
    some().await;
    assert_eq!(k.driver.opened.lock().unwrap().len(), 1);
    std::fs::remove_dir(&block).unwrap();
    // again and again: on a busy computer a second save may fail only after the clock was moved
    until("fetched", || {
        k.net.ahead.fetch_add(31_000, Ordering::Relaxed);
        k.driver.opened.lock().unwrap().len() == 2
    })
    .await;
    assert_eq!(r.read_u8().await.unwrap(), b'f');
}

/// A start found the part too short and believes nothing: the record has to say so too before there is a new one.
#[tokio::test]
async fn a_start_that_forgets_bytes_writes_it_down_before_the_fetch() {
    let k = kit(1 << 20).await;
    let h = k.film(Mode::Warm).await;
    until("whole", || k.file(&h)["complete"] == true).await;
    k.beat.abort();
    k.net.stop();
    std::fs::write(k.dir.join("cache").join(&h).join("0.part"), b"short").unwrap();
    let places = Places {
        cache: k.dir.join("cache"),
        keep: k.dir.join("keep"),
        data: Some(k.dir.join("data")),
    };
    let slot = Slot {
        driver: k.driver.clone(),
        login: None,
    };
    let net = Net::new(vec![slot], Gate::direct(&Default::default()), places);
    assert_eq!(net.item_json(&h).unwrap()["files"][0]["have"], 0);
    let saves = net.no_saves();
    let beat = beating(&net, &Arc::default());
    until("ready", || net.json()["networks"][0]["state"] == "ready").await;
    some().await;
    assert_eq!(k.driver.opened.lock().unwrap().len(), 1);
    drop(saves);
    until("whole again", || {
        net.item_json(&h).unwrap()["files"][0]["complete"] == true
    })
    .await;
    let record = std::fs::read(k.dir.join("cache").join(&h).join("item.json")).unwrap();
    let record: Value = serde_json::from_slice(&record).unwrap();
    assert_eq!(record["files"][0]["have"], json!([[0, 1 << 20]]));
    beat.abort();
}

#[tokio::test]
async fn the_minute_for_an_answer_begins_when_the_question_is_out() {
    let k = kit(1 << 20).await;
    let go = Arc::new(Notify::new());
    *k.driver.asks.lock().unwrap() = Some(go.clone());
    let h = k.film(Mode::Warm).await;
    until("opened", || k.driver.opened.lock().unwrap().len() == 1).await;
    let status = || {
        let all = k.net.downloads().0;
        all.iter()
            .find(|r| r["infoHash"] == *h)
            .map(|r| r["files"][0]["status"].clone())
    };
    // longer than the layer waits between two looks at its clock
    let look = || tokio::time::sleep(Duration::from_millis(1200));
    let ahead = |ms| k.net.ahead.fetch_add(ms, Ordering::Relaxed);
    // a place and the connection may take 50 s, and then the minute is whole
    ahead(45_000);
    look().await;
    ahead(45_000);
    look().await;
    assert_eq!(status().unwrap(), "asking");
    go.notify_one();
    look().await;
    ahead(55_000);
    look().await;
    assert_eq!(status().unwrap(), "asking");
    ahead(5_000);
    until("given up", || status().unwrap() == "waiting").await;
    assert_eq!(k.driver.opened.lock().unwrap().len(), 1);
}
