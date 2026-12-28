package watch.mote.app;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

/** A file that begins like a .torrent and never ends. In Java: the test's own process has no Kotlin library. */
public class Endless extends ContentProvider {
  private final List<ParcelFileDescriptor> open = new ArrayList<>();

  @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
    try {
      ParcelFileDescriptor[] pipe = ParcelFileDescriptor.createPipe();
      android.system.Os.write(pipe[1].getFileDescriptor(), new byte[] {'d', '8'}, 0, 2);
      open.add(pipe[1]);
      return pipe[0];
    } catch (IOException | android.system.ErrnoException e) {
      throw new FileNotFoundException();
    }
  }

  @Override public boolean onCreate() { return true; }
  @Override public String getType(Uri uri) { return "application/x-bittorrent"; }
  @Override public Cursor query(Uri uri, String[] a, String b, String[] c, String d) { return null; }
  @Override public Uri insert(Uri uri, ContentValues v) { return null; }
  @Override public int delete(Uri uri, String a, String[] b) { return 0; }
  @Override public int update(Uri uri, ContentValues v, String a, String[] b) { return 0; }
}
