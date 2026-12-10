package io.rularr.app.ui

import java.util.Locale

/** Texts: English in the code, Swedish when the phone/TV is set to Swedish (same keys as the Apple TV app) */
fun L(en: String, vararg args: Any): String {
    val s = if (Locale.getDefault().language == "sv") SV[en] ?: en else en
    return if (args.isEmpty()) s else String.format(s, *args)
}

private val SV = mapOf(
    "Home" to "Hem", "Library" to "Bibliotek", "Discover" to "Upptäck", "Search" to "Sök", "Settings" to "Inställningar",
    "Continue watching" to "Fortsätt titta", "New in the library" to "Nytt i biblioteket", "Upcoming episodes" to "Kommande avsnitt",
    "Your requests" to "Dina önskningar", "Trending" to "Populärt just nu", "From %s" to "Från %s", "See all" to "Visa alla",
    "CONTINUE WATCHING" to "FORTSÄTT TITTA", "NEW IN THE LIBRARY" to "NYTT I BIBLIOTEKET",
    "Play" to "Spela", "Resume" to "Fortsätt", "From the beginning" to "Från början", "More info" to "Mer info",
    "Mark as watched" to "Markera som sedd", "Watched" to "Sedd", "Cast" to "Skådespelare", "Similar" to "Liknande",
    "1 season" to "1 säsong", "%d seasons" to "%d säsonger", "Season %d" to "Säsong %d", "Series" to "Serie", "Movie" to "Film",
    "Recently added" to "Senast tillagda", "A–Z" to "A–Ö", "Highest rated" to "Högst betyg", "Newest first" to "Nyast först",
    "In the library" to "I biblioteket", "At %s" to "Hos %s", "Available to request" to "Kan önskas", "No results." to "Inga träffar.",
    "Search your library, your friends' libraries and everything you can request." to "Sök i ditt bibliotek, dina vänners bibliotek och allt du kan önska.",
    "Search your library and your friends' libraries." to "Sök i ditt bibliotek och dina vänners bibliotek.",
    "Popular movies" to "Populära filmer", "Popular series" to "Populära serier", "Upcoming movies" to "Kommande filmer", "Upcoming series" to "Kommande serier",
    "Series by network" to "Serier per kanal", "Films by studio" to "Filmer per studio", "Film genres" to "Filmgenrer", "Series genres" to "Seriegenrer",
    "Request" to "Önska", "Requested" to "Önskad", "All seasons" to "Alla säsonger",
    "Requested – it will show up in the library when it's ready" to "Önskad – den dyker upp i biblioteket när den är klar",
    "Ready to watch" to "Klar att se", "Partly available" to "Delvis tillgänglig", "Declined" to "Nekad", "Failed" to "Misslyckades",
    "Waiting for approval" to "Väntar på godkännande", "Looking for it" to "Letar", "On its way" to "På väg",
    "Today %s" to "Idag %s", "%s left" to "%s kvar", "Tomorrow %s" to "Imorgon %s", "Nothing here right now." to "Inget här just nu.",
    "Choose your Rularr server" to "Välj din Rularr-server", "Looking for Rularr on your network…" to "Letar efter Rularr i ditt nätverk…",
    "Or type the address, e.g. 192.168.1.2:8585" to "Eller skriv adressen, t.ex. 192.168.1.2:8585", "Connect" to "Anslut",
    "That doesn't look like an address" to "Det där ser inte ut som en adress",
    "Username" to "Användarnamn", "Password" to "Lösenord", "Sign in" to "Logga in",
    "Use a code instead" to "Använd en kod i stället", "Use password instead" to "Använd lösenord i stället", "Other server" to "Annan server",
    "Sign in with your phone" to "Logga in med telefonen",
    "Open Rularr on your phone or computer, choose “Sign in on TV” in the menu and enter this code:" to "Öppna Rularr på telefonen eller datorn, välj ”Logga in på TV” i menyn och skriv in den här koden:",
    "Couldn't reach the server: %s" to "Kunde inte nå servern: %s", "Can't reach Rularr" to "Når inte Rularr", "Try again" to "Försök igen",
    "Signed in as %s" to "Inloggad som %s", "Sign out" to "Logga ut", "Friends' libraries: %s" to "Vänners bibliotek: %s",
    "Settings for the server and the whole stack are in Rularr on your phone or computer." to "Inställningar för servern och hela stacken finns i Rularr på telefonen eller datorn.",
    "Audio and subtitles" to "Ljud och undertexter", "Audio" to "Ljud", "Subtitles" to "Undertexter", "Off" to "Av",
    "%s (burned in)" to "%s (inbränd)", "Couldn't play" to "Kunde inte spela", "Close" to "Stäng",
    "Skip intro" to "Hoppa över intro", "Skip recap" to "Hoppa över sammanfattning", "Next episode" to "Nästa avsnitt",
    "Next episode in %d s" to "Nästa avsnitt om %d s", "Always skip intro" to "Hoppa alltid över intro",
)
