import kotlinx.kover.gradle.plugin.dsl.CoverageUnit

// Every decision of the app that needs no Android: plain Kotlin, tested on the JVM, held to a coverage gate as the
// page's modules are (rule 2). The app module is a thin shell around it.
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
