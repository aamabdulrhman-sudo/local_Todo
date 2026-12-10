plugins {
  alias(libs.plugins.android.application)
}

android {
  namespace = "sa.aaam.mydo"
  compileSdk = 36

  defaultConfig {
    applicationId = "sa.aaam.mydo"
    minSdk = 24
    targetSdk = 36
    versionCode = 1
    versionName = "1.0.0"
    buildConfigField("String", "APP_URL", "\"https://mydo.aaam.sa\"")
  }

  signingConfigs {
    create("release") {
      val ks = file("../../release/maktab-release.jks")
      if (ks.exists()) {
        storeFile = ks
        storePassword = System.getenv("MAKTAB_STORE_PASSWORD") ?: "maktab2026"
        keyAlias = System.getenv("MAKTAB_KEY_ALIAS") ?: "maktab"
        keyPassword = System.getenv("MAKTAB_KEY_PASSWORD") ?: "maktab2026"
      }
    }
  }

  buildTypes {
    release {
      isMinifyEnabled = false
      proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
      val ks = file("../../release/maktab-release.jks")
      if (ks.exists()) {
        signingConfig = signingConfigs.getByName("release")
      }
    }
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }

  buildFeatures {
    buildConfig = true
    compose = false
    aidl = false
    shaders = false
  }
}

dependencies {
  implementation(libs.androidx.core.ktx)
  implementation(libs.androidx.appcompat)
  implementation(libs.androidx.swiperefreshlayout)
  implementation(libs.androidx.work.runtime.ktx)
}
