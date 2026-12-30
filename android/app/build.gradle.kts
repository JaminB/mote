plugins {
  alias(libs.plugins.android)
}

// The bridge library is built by cargo into android/native/<channel>/<abi>/ (not committed): the one for `play` has no network. Which processors go into the APK:
// phones are arm64; the emulator in CI is x86_64.
val abis = providers.gradleProperty("mote.abis").orElse("arm64-v8a").map { it.split(',') }

/** The lines of 64 hex digits in a file of android/. */
fun hexLines(name: String) = providers.fileContents(rootProject.layout.projectDirectory.file(name)).asText.get().lines().filter { Regex("[0-9a-f]{64}").matches(it) }

android {
  namespace = "watch.mote.app"
  compileSdk = 36

  defaultConfig {
    applicationId = "watch.mote.app"
    minSdk = 26
    targetSdk = 36
    versionCode = providers.gradleProperty("mote.build").map(String::toInt).getOrElse(1) // set by CI alone, for a second build
    versionName = "0.1.0"
    testInstrumentationRunner = "watch.mote.app.TestRunner"
    ndk { abiFilters += abis.get() }
  }

  // One app, two ways to get it: the same package and key, so one can be installed over the other. Updater code may
  // exist only in src/github, never in src/main or src/play (scripts/android-manifest.mjs and scripts/play-clean.mjs check the built APKs).
  flavorDimensions += "channel"
  productFlavors {
    create("github") {
      dimension = "channel"
      buildConfigField("String", "CHANNEL", "\"github\"")
      // public halves, which may be none yet: then a release has no updater (src/github)
      buildConfigField("String", "NOTE_KEYS", hexLines("release-keys.txt").joinToString("\\n", "\"", "\""))
      buildConfigField("String", "RELEASE_CERT", hexLines("release-cert.txt").joinToString("", "\"", "\""))
    }
    create("play") {
      dimension = "channel"
      buildConfigField("String", "CHANNEL", "\"play\"")
    }
  }

  // public on purpose, it protects nothing (../debug.keystore.txt): one test build installs over another and keeps the library
  signingConfigs.getByName("debug") {
    storeFile = rootDir.resolve("debug.keystore")
    storeType = "pkcs12"
    storePassword = "android"
    keyAlias = "androiddebugkey"
    keyPassword = "android"
  }

  buildTypes {
    debug {
      // beside the real app, never over it
      applicationIdSuffix = ".debug"
    }
    release {
      isMinifyEnabled = false // the native library looks NativeBridge up by name: with R8 it needs a keep rule
    }
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }

  buildFeatures { buildConfig = true }

  // plugins to try, in the tests' own APK only
  sourceSets.getByName("androidTest") {
    assets.directories.add(rootDir.resolve("../test/fixtures/android").path)
    assets.directories.add(rootDir.resolve("../plugins").path)
  }
  // two libraries: only the app from GitHub has networks in it (scripts/play-clean.mjs checks the built APKs)
  for (channel in listOf("github", "play")) {
    sourceSets.getByName(channel) { jniLibs.directories.add(rootDir.resolve("native/$channel").path) }
  }

  lint {
    warningsAsErrors = true
    // these turn red when somebody else publishes something, not when this code changes
    disable += setOf("GradleDependency", "NewerVersionAvailable", "AndroidGradlePluginVersion", "OldTargetApi")
    disable += "ChromeOsAbiSupport" // phones first: x86_64 is built for the emulator alone
    disable += "UsableSpace" // asks for space that must be claimed at once; the bridge fills its cache over months
  }
}

// A release has its own key or is not built at all: neither unsigned nor, by mistake, with the public one. Gradle never gets the real key:
// android-release.yml asks for an unsigned file by name (-Pmote.unsigned=true), which no phone installs, and signs it in a job of its own.
val releaseKey = tasks.register("releaseKey") {
  val key = android.buildTypes.getByName("release").signingConfig?.takeIf { it.name != "debug" && it.storeFile != null }?.name
  val unsigned = providers.gradleProperty("mote.unsigned").orNull == "true"
  doLast { if (key == null && !unsigned) throw GradleException("no release key: a release is never signed with the test key") }
}
tasks.matching { Regex("pre\\w+ReleaseBuild").matches(it.name) }.configureEach { dependsOn(releaseKey) }

dependencies {
  implementation(project(":core"))
  "githubImplementation"(project(":updater")) // never in the Play version
  implementation(libs.webkit)
  androidTestImplementation(libs.junit)
  androidTestImplementation(libs.test.runner)
  androidTestImplementation(libs.test.junit)
}

// The page exactly as `npm run build` leaves it in dist/, as assets/www/. Nothing is transformed (rule 4).
abstract class BundlePage : DefaultTask() {
  @get:InputDirectory
  @get:PathSensitive(PathSensitivity.RELATIVE)
  abstract val page: DirectoryProperty

  @get:OutputDirectory
  abstract val assets: DirectoryProperty

  @get:Inject
  abstract val files: FileSystemOperations

  @TaskAction
  fun copy() {
    require(page.file("index.html").get().asFile.isFile) { "dist/ holds no page: run npm run build first" }
    files.sync {
      from(page)
      exclude(".nojekyll") // for GitHub Pages only
      into(assets.dir("www"))
    }
  }
}

androidComponents {
  onVariants { variant ->
    val name = variant.name.replaceFirstChar { it.uppercase() }
    val bundle = tasks.register<BundlePage>("bundle${name}Page") {
      page = rootProject.layout.projectDirectory.dir("../dist")
    }
    variant.sources.assets?.addGeneratedSourceDirectory(bundle, BundlePage::assets)
  }
}
