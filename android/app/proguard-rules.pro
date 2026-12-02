# kotlinx.serialization: keep the generated serializers of our models
-keepattributes *Annotation*, InnerClasses
-keepclassmembers class io.rularr.app.data.** { *** Companion; }
-keepclasseswithmembers class io.rularr.app.data.** { kotlinx.serialization.KSerializer serializer(...); }
-keep,includedescriptorclasses class io.rularr.app.data.**$$serializer { *; }
-dontwarn org.slf4j.**
