import kotlinx.kover.gradle.plugin.dsl.CoverageUnit

// The app's own updater, in the app from GitHub alone: the Play version is not linked with it (../app/build.gradle.kts, and
// scripts/play-clean.mjs looks into what was built). Plain Kotlin like ../core, tested the same way and held to the same gate.
plugins {
  alias(libs.plugins.kotlin.jvm)
  alias(libs.plugins.kover)
}

java {
  sourceCompatibility = JavaVersion.VERSION_17
  targetCompatibility = JavaVersion.VERSION_17
}

kotlin {
  compilerOptions {
    jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    allWarningsAsErrors = true
  }
}

dependencies {
  implementation(project(":core"))
  testImplementation(libs.junit)
}

kover {
  reports {
    verify {
      rule {
        bound {
          minValue = 95
          coverageUnits = CoverageUnit.LINE
        }
        bound {
          minValue = 85
          coverageUnits = CoverageUnit.BRANCH
        }
      }
    }
  }
}
