import java.util.Properties

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

apply(from = "offline-speech-model.gradle")

val mobileDirectory = rootProject.projectDir.parentFile
val verifyConversationAssets = tasks.register<Exec>("verifyConversationAssets") {
    val verifier = mobileDirectory.resolve("tool/VerifyConversationAssets.java")
    inputs.file(verifier)
    inputs.dir(mobileDirectory.resolve("shared-conversation"))
    inputs.dir(mobileDirectory.resolve("assets/shared-conversation"))
    val javaName = if (System.getProperty("os.name").startsWith("Windows")) "java.exe" else "java"
    commandLine(File(System.getProperty("java.home"), "bin/$javaName"), verifier, mobileDirectory)
}
tasks.matching { it.name.startsWith("compileFlutterBuild") }.configureEach {
    dependsOn(verifyConversationAssets)
}

val releaseKeys = Properties()
val releaseKeysFile = rootProject.file("key.properties")
if (releaseKeysFile.isFile) releaseKeysFile.inputStream().use { releaseKeys.load(it) }
val hasReleaseKeys = listOf("storeFile", "storePassword", "keyAlias", "keyPassword")
    .all { !releaseKeys.getProperty(it).isNullOrBlank() }
// Debug builds remain available without release credentials. Never fall back to debug signing.
gradle.taskGraph.whenReady {
    if (allTasks.any { it.project == project && it.name.contains("Release") }) {
        check(hasReleaseKeys) { "Release signing requires android/key.properties (storeFile, storePassword, keyAlias, keyPassword)." }
    }
}

android {
    namespace = "com.soduwork.mobile"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    // Flutter's NDK download probe otherwise creates a C/C++ compiler test
    // for its empty placeholder project. This app has no native C/C++ sources;
    // use an explicit NONE-language project so the Android toolchain is only
    // configured for plugin packaging and symbol handling.
    externalNativeBuild {
        cmake {
            path = file("CMakeLists.txt")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "com.soduwork.mobile"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        create("release") {
            if (hasReleaseKeys) {
                storeFile = rootProject.file(releaseKeys.getProperty("storeFile"))
                storePassword = releaseKeys.getProperty("storePassword")
                keyAlias = releaseKeys.getProperty("keyAlias")
                keyPassword = releaseKeys.getProperty("keyPassword")
            }
        }
    }
    buildTypes {
        release {
            signingConfig = signingConfigs.getByName("release")
            proguardFiles("speech-proguard.pro")
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}

dependencies {
    testImplementation("junit:junit:4.13.2")
}
