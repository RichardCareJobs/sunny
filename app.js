
/* Sunny app.js — Bottom Card, No Filters (build: 2025-10-10-f)
   - Map-only UI with a bottom detail card (replaces popups)
   - Filters UI removed
   - Custom pins from icons/marker.png (or window.SUNNY_ICON_URL)
*/
console.log("Sunny app.js loaded: Bottom Card (No Filters) 2025-10-10-f");

(function () {
  const DEFAULT_VIEW = { lat: -32.9267, lng: 151.7789, zoom: 12 };

  // Map controls temporarily hidden while the map UI is tidied up. Flip to true to bring one back;
  // all underlying logic (crawl builder, wishlist storage/sheet, hot spots code) is left intact.
  const MAP_UI = { crawlFab:false, hotSpotsTray:false, savesFab:false };

  const VENUE_CACHE_KEY = "sunny-pubs-venues";
  const VENUE_PHOTO_CACHE_KEY = "sunny-pubs-venue-photos-v2";
  const FAVOURITES_STORAGE_KEY = "sunny:favourites:v1";
  const SUNNY_SAVES_STORAGE_KEY = "sunny_saves_v1";
  const VIEWPORT_CACHE_SESSION_KEY = "sunny-viewport-cache-v1";
  const VIEWPORT_CACHE_TTL_MS = 1000 * 60 * 30;
  const VIEWPORT_CACHE_GRID_DEG = 0.05;
  const SEARCH_AREA_CACHE_KEY = "sunny-search-areas-v1";
  const PLACES_SEARCH_BUDGET_KEY = "sunny-places-search-budget-v1";
  const PLACES_DETAILS_BUDGET_KEY = "sunny-places-details-budget-v1";
  // Card opens that miss the Supabase cache. Generous for people, tight for scripts.
  const PLACES_DETAILS_BUDGET_LIMITS = [{ windowMs: 10 * 60 * 1000, max: 40 }, { windowMs: 24 * 60 * 60 * 1000, max: 150 }];
  // A full map search is 4 calls (5 with the "pub" fallback).
  const SEARCH_BUNDLE_CALLS = 4;
  const VENUE_DETAILS_CACHE_TTL_MS = 28 * 24 * 60 * 60 * 1000;
  const SUPABASE_URL = "https://ivylljoqjswkuyrpevmg.supabase.co";
  const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Iml2eWxsam9xanN3a3V5cnBldm1nIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM4OTk4NzksImV4cCI6MjA4OTQ3NTg3OX0.nyRzoYBdJeMg2CR45WRR7bDMkHSi524z_dLfASIBczs";

  let venueDetailsSupabase = null;
  function getVenueDetailsSupabase() {
    if (venueDetailsSupabase) return venueDetailsSupabase;
    if (!window.supabase?.createClient) return null;
    try { venueDetailsSupabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY); } catch(e) { return null; }
    return venueDetailsSupabase;
  }

  // Every billed Google Places request should land in places_api_calls so the Supabase numbers
  // reconcile with the Google invoice. Calls are queued (the Supabase script loads async and the
  // first map search often finishes before it is ready), then flushed in small batches.
  const PLACES_LOG_FLUSH_MS = 2000;
  const PLACES_LOG_MAX_BATCH = 25;
  const PLACES_LOG_MAX_QUEUE = 500;
  const PLACES_LOG_DIAGNOSTIC_FIELDS = ["reason","pass_label","tile_key","zoom","discarded","unique_new"];
  const placesLogQueue = [];
  let placesLogTimer = null;
  let placesLogDiagnosticsSupported = true;
  function getPlacesLogSessionId() {
    try {
      if (window.SunnyAnalytics?.initSessionId) return window.SunnyAnalytics.initSessionId();
      return sessionStorage.getItem("sunny_session_id");
    } catch { return null; }
  }
  function schedulePlacesLogFlush(delay = PLACES_LOG_FLUSH_MS) {
    if (placesLogTimer) return;
    placesLogTimer = setTimeout(() => { placesLogTimer = null; flushPlacesApiLog(); }, delay);
  }
  function flushPlacesApiLog() {
    if (!placesLogQueue.length) return;
    const sb = getVenueDetailsSupabase();
    if (!sb) { schedulePlacesLogFlush(); return; }
    const batch = placesLogQueue.splice(0, PLACES_LOG_MAX_BATCH);
    const rows = placesLogDiagnosticsSupported
      ? batch
      : batch.map(row => { const copy = { ...row }; PLACES_LOG_DIAGNOSTIC_FIELDS.forEach(k => delete copy[k]); return copy; });
    Promise.resolve(sb.from("places_api_calls").insert(rows)).then(({ error } = {}) => {
      // Diagnostic columns not deployed yet (PostgREST "column not found"): resend the batch
      // without them so the basic call log keeps working.
      if (error && placesLogDiagnosticsSupported && (error.code === "PGRST204" || /column/i.test(error.message || ""))) {
        placesLogDiagnosticsSupported = false;
        placesLogQueue.unshift(...batch);
      }
    }).catch(() => {}).finally(() => {
      if (placesLogQueue.length) schedulePlacesLogFlush(0);
    });
  }
  function logPlacesApiCall({ callType, billingTier, placeId, resultCount, reason, passLabel, tileKey, zoom, discarded, uniqueNew }) {
    try {
      const sessionId = getPlacesLogSessionId();
      if (!sessionId) return;
      if (placesLogQueue.length >= PLACES_LOG_MAX_QUEUE) placesLogQueue.shift();
      placesLogQueue.push({
        session_id: sessionId,
        call_type: callType,
        billing_tier: billingTier,
        place_id: placeId ?? null,
        result_count: resultCount ?? null,
        session_code: window.SunnyLiveCrawl?.getSessionCode?.() ?? null,
        created_at: new Date().toISOString(),
        reason: reason ?? null,
        pass_label: passLabel ?? null,
        tile_key: tileKey ?? null,
        zoom: typeof zoom === "number" ? Math.round(zoom) : null,
        discarded: typeof discarded === "boolean" ? discarded : null,
        unique_new: typeof uniqueNew === "number" ? uniqueNew : null,
      });
      if (placesLogQueue.length >= PLACES_LOG_MAX_BATCH) flushPlacesApiLog();
      else schedulePlacesLogFlush();
    } catch { /* no-op */ }
  }
  try {
    // Don't lose the tail of the queue when the tab is backgrounded or closed.
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushPlacesApiLog(); });
  } catch { /* no-op */ }

  const PRIMARY_PUB_TYPES = ["bar", "pub"];
  const SECONDARY_PUB_TYPES = ["night_club"];
  const SECONDARY_FOOD_TYPES = ["restaurant"];
  const DEFAULT_CITY_RADIUS_M = 2500;
  const PLACES_QUERY_RADIUS_MIN_M = 2000;
  const PLACES_QUERY_RADIUS_MAX_M = 12000;
  const RADIUS_EXPANSION_STEP_M = 2000;
  const MIN_PRIMARY_RESULTS = 3;
  const MIN_TOTAL_RESULTS = 24;
  const PUB_BAR_MIN_SHARE = 0.7;
  const INCLUDE_CAFES_DEFAULT = false;
  // Verified against Places API (New) docs (2024).
  // displayName / businessStatus / primaryType are Pro tier for both Nearby Search and
  // Place Details; all other fields below are Essentials or Pro. No Atmosphere fields.
  // Broad search calls billing: Nearby Search Pro / Text Search Pro.
  const PLACE_SEARCH_FIELDS = [
    "id","displayName","location","types","primaryType",
    "businessStatus","shortFormattedAddress"
  ];
  // Enterprise + Atmosphere tier for Place Details. Only requested via enrichPlaceQualification.
  const PLACE_QUALIFICATION_FIELDS = [
    "id","outdoorSeating","servesBeer","servesWine","servesCocktails"
  ];
  // regularOpeningHours is Enterprise tier for Place Details; photos references are Essentials
  // IDs Only. This combination bills at Place Details Enterprise.
  // Fetched separately from PLACE_QUALIFICATION_FIELDS — never bundled into the same call.
  const PLACE_DETAIL_FIELDS = [
    "id","displayName","location","shortFormattedAddress",
    "regularOpeningHours","photos"
  ];
  // Alias kept for crawl-builder detail fetches that still need all display data
  const NEW_PLACES_SEARCH_FIELDS = PLACE_SEARCH_FIELDS;
  const MIN_CONFIRMED_RESULTS = 10;
  const MAX_BACKGROUND_ENRICHMENTS_PER_LOAD = 5;
  const MAX_BACKGROUND_ENRICHMENTS_PER_SESSION = 15;
  const QUALIFICATION_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
  const EXCLUDED_PRIMARY_TYPES = new Set([
    // Coffee / non-alcohol
    "coffee_shop",
    // Fast food / takeaway
    "fast_food_restaurant","meal_takeaway","meal_delivery","sandwich_shop",
    "hamburger_restaurant","pizza_restaurant","diner",
    // Cuisine-specific restaurants (kept unless Google confirms they serve alcohol)
    "greek_restaurant","mediterranean_restaurant","middle_eastern_restaurant",
    "turkish_restaurant","lebanese_restaurant","american_restaurant",
    "mexican_restaurant","latin_american_restaurant","french_restaurant",
    "spanish_restaurant","italian_restaurant","chinese_restaurant",
    "japanese_restaurant","sushi_restaurant","ramen_restaurant",
    "korean_restaurant","thai_restaurant","vietnamese_restaurant",
    "indian_restaurant","seafood_restaurant","steak_house",
    "barbecue_restaurant","buffet_restaurant","african_restaurant",
    "noodle_restaurant","asian_restaurant",
    // Dietary / dessert
    "vegetarian_restaurant","vegan_restaurant","breakfast_restaurant",
    "brunch_restaurant","ice_cream_shop","dessert_shop","bakery",
    // Retail / services
    "grocery_store","supermarket","convenience_store","gas_station",
    "pharmacy","drug_store","department_store","shopping_mall","clothing_store",
    "car_wash","laundry","lodging","hotel","motel","hostel",
    "car_rental","travel_agency","insurance_agency","real_estate_agency"
  ]);
  // Venue eligibility lists shared by the map loading flow (fetchPlacesForBounds) and search.
  const VENUE_ALLOW_TYPES=["bar","pub","restaurant","night_club","wine_bar","sports_bar","cocktail_bar","brewery"];
  const VENUE_EXCLUDE_TYPES=[
    "fast_food_restaurant",
    "convenience_store","gas_station","supermarket","grocery_or_supermarket",
    "pharmacy","drugstore","department_store","shopping_mall",
    "meal_delivery","meal_takeaway",
    "bakery","liquor_store","store","car_wash","laundry",
    "lodging","car_rental","travel_agency","insurance_agency",
    "real_estate_agency","moving_company"
  ];
  const VENUE_NAME_EXCLUSIONS=[
    "zambrero","mcdonald","kfc","subway","domino","pizza hut","hungry jack","guzman","gyg","taco bell",
    "7-eleven","7 eleven","bp","shell","ampol","caltex","mobil","service station","petrol","servo",
    "red rooster","oporto","nando","chicken treat","el jannah",
    "boost juice","chatime","gong cha","bubble tea",
    "grill'd","betty's burgers","five guys","carl's jr","wendy's","burger king","in-n-out",
    "sushi hub","sushi sushi","roll'd","mad mex","salsa's",
    "donut king","krispy kreme","baskin","cold rock","gelato messina",
    "starbucks","gloria jean","jamaica blue",
    "bakers delight","brumby","pie face","ferguson plarre",
    "kebab","charcoal chicken","fish & chip","fish and chip","fish n chip",
    "pizza capers","crust pizza","la porchetta","eagle boys",
    "oliver's real food","sumo salad","soul origin"
  ];
  const DEBUG_PLACES = false;
  const DEBUG_FILTERS = false;
  const DEBUG_PERF = false;
  const DEBUG_CRAWL = true;
  const DEBUG_REFRESH = true;
  const OUTDOOR_ONLY = true;
  const preferPubsAndBarsForCrawls = true;
  const DEV_PLACES_LOGGING = DEBUG_PLACES || ["localhost","127.0.0.1",""].includes(window.location.hostname);
  const DEV_CRAWL_LOGGING = DEV_PLACES_LOGGING;
  const MAP_PROVIDER = window.SUNNY_PROVIDER || "google";
  window.SUNNY_PROVIDER = MAP_PROVIDER;

  const analytics = window.SunnyAnalytics || null;
  function trackEvent(eventName, params = {}, options = {}){
    if(!analytics || typeof analytics.track!=="function") return;
    analytics.track(eventName, params, options);
  }

  let map;
  let markersLayer = [];
  const markersById = new Map();
  const markerLastSeenAt = new Map();
  const shownVenueIds = new Set();
  let markerClusterer = null;
  const CLUSTER_THRESHOLD = 60;
  let locateButton = null;
  let allVenues = {};
  let backgroundEnrichmentSessionCount = 0;
  const venueScoreCache = new Map();
  let venuePhotoCache = loadLocal(VENUE_PHOTO_CACHE_KEY) || {};
  if(!venuePhotoCache || typeof venuePhotoCache!=="object") venuePhotoCache={};
  let userLocation = null;
  let locationWatchId = null;
  let locationWatchTimer = null;
  let hasCenteredOnUser = false;
  let userLocationMarker = null;
  let userLocationAccuracyCircle = null;

  const MAX_LOCATION_WAIT_MS = 15000;
  const DESIRED_LOCATION_ACCURACY_METERS = 250;

  const MOVE_DEBOUNCE_MS = 1000;
  const MARKER_BATCH_SIZE = 50;
  const MARKER_STALE_REMOVE_MS = 1000 * 60 * 12;
  const ALLVENUES_MAX_SIZE = 500;
  const ALLVENUES_EVICT_AGE_MS = 1000 * 60 * 30;
  let moveTimer = null;
  let hasInitialMapLoad = false;
  let locationResolved = false;
  let pendingSearch = false;
  let pendingMarkerRenderToken = 0;

  let openVenueId = null;
  let isRenderingMarkers = false;
  let detailCard = null;
  let imageViewerModal = null;
  let ratingCard = null;
  let venueStatusEl = null;
  let sharedCrawlOverlayEl = null;
  let sharedCrawlDebugPanelEl = null;
  let sharedCrawlInviteEl = null;
  let sharedCrawlInviteDismissTimer = null;
  let sharedCrawlInviteCleanup = null;
  let pendingSharedCrawl = null;
  let sharedCrawlLoadingController = null;
  let sharedCrawlLoadRequestId = 0;

  let venueCountToast = null;
  let venueCountTimer = null;
  let appToastEl = null;
  let appToastTimer = null;
  let favouritesList = [];
  let favouritesFabButton = null;
  let favouritesFabBadge = null;
  let favouritesSheet = null;
  let favouritesSheetBody = null;
  let favouritesBackdrop = null;
  let savesList = [];
  let savesFabButton = null;
  let savesFabBadge = null;
  let savesSheet = null;
  let savesSheetBody = null;
  let savesBackdrop = null;
  let savesSortMode = "recent";
  let bottomRightActions = null;

  const CRAWL_DEFAULT_HANG_MINUTES = 45;
  const CRAWL_TIME_STEP_MINUTES = 15;
  const MAX_CRAWL_VENUES = 12;
  const CRAWL_MAX_STEP_METERS = 200;
  const SHARED_CRAWL_VERSION = 2;
  const MAX_SHARED_SKINNY_VENUES = 15;
  const MAX_SHARED_COMPRESSED_CHARS = 6000;
  const MAX_SHARED_DECOMPRESSED_CHARS = 50000;
  const SHARED_CRAWL_REHYDRATE_CONCURRENCY = 4;
  const SHARED_CRAWL_INVITE_AUTO_DISMISS_MS = 4000;
  const INCLUDE_NO_OUTDOOR_STORAGE_KEY = "sunny_include_no_outdoor";
  const INITIAL_LOCATION_VIEW_STORAGE_KEY = "sunny_initial_location_view";

  let crawlLayer = [];
  let crawlState = null;
  let isCrawlMode = false;
  let hasAutoFitCrawlOnLoad = false;
  let pendingCrawlFitReason = null;
  let crawlBuildStartTime = null;
  let crawlBuilder = null;
  let crawlControls = null;
  let crawlCard = null;
  let crawlListPanel = null;
  let crawlAddPanel = null;
  let crawlNotifications = new Map();
  let recentCrawlSignatures = [];
  let crawlBuildRequestId = 0;
  let isCrawlBuildInProgress = false;
  let activeSearchId = 0;
  let activeRequestId = 0;
  let includeNoOutdoorVenues = loadIncludeNoOutdoorPreference();
  let initialLocationView = loadInitialLocationView();

  const MARKER_ICON_URL = window.SUNNY_ICON_URL || "/icons/marker.png";
  let markerIcon = null;
  let markerScaledSize = null;
  let markerAnchorPoint = null;
  const searchAreaCache = new Map();
  const searchesInFlight = new Map();
  const crawlVenueCache = new Map();

  // Helpers
  function setupHeaderMenu(){
    const button = document.getElementById("menuBtn");
    const menu = document.getElementById("headerMenu");
    if (!button || !menu) return;
    const closeMenu = () => {
      menu.hidden = true;
      button.setAttribute("aria-expanded", "false");
    };
    const openMenu = () => {
      menu.hidden = false;
      button.setAttribute("aria-expanded", "true");
    };
    const toggleMenu = () => {
      if (menu.hidden) openMenu();
      else closeMenu();
    };
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      toggleMenu();
    });
    menu.addEventListener("click", (event) => {
      if (event.target.closest("a")) closeMenu();
    });
    document.addEventListener("click", (event) => {
      if (menu.hidden) return;
      if (menu.contains(event.target) || button.contains(event.target)) return;
      closeMenu();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !menu.hidden) closeMenu();
    });
    document.querySelectorAll("[data-cookie-settings]").forEach((link) => {
      link.addEventListener("click", (e) => {
        e.preventDefault();
        closeMenu();
        if (window.SunnyConsent) window.SunnyConsent.showConsentBanner();
      });
    });
  }
  function saveLocal(k,v){ try{localStorage.setItem(k,JSON.stringify({v,t:Date.now()}));}catch{} }
  function loadLocal(k,maxAge=null){
    try{const raw=localStorage.getItem(k); if(!raw) return null; const {v,t}=JSON.parse(raw); if(maxAge!=null&&Date.now()-t>maxAge) return null; return v;}catch{return null;}
  }
  function perfLog(message,data={}){
    if(!(DEBUG_PERF || ["localhost","127.0.0.1",""].includes(window.location.hostname))) return;
    const payload=Object.keys(data).length ? ` ${JSON.stringify(data)}` : "";
    console.log(`[Perf] ${message}${payload}`);
  }
  function showAppToast(message){
    if(!message) return;
    if(!appToastEl){
      appToastEl=document.createElement("div");
      appToastEl.className="app-toast";
      document.body.appendChild(appToastEl);
    }
    appToastEl.textContent=message;
    appToastEl.classList.add("show");
    if(appToastTimer) clearTimeout(appToastTimer);
    appToastTimer=setTimeout(()=>{
      if(appToastEl) appToastEl.classList.remove("show");
    },2200);
  }
  function parseSavedAt(value){
    if(typeof value==="number"&&Number.isFinite(value)) return value;
    const dateMs=Date.parse(String(value||""));
    if(Number.isFinite(dateMs)) return dateMs;
    return Date.now();
  }
  function normalizeFavouriteEntry(entry){
    if(!entry||typeof entry!=="object") return null;
    const placeId=String(entry.placeId||entry.place_id||entry.id||"").trim();
    const name=String(entry.name||"").trim();
    const lat=Number(entry.lat);
    const lng=Number(entry.lng);
    if(!placeId||!name||!Number.isFinite(lat)||!Number.isFinite(lng)) return null;
    return {
      placeId,
      name,
      address: String(entry.address||entry.suburb||entry.vicinity||"").trim(),
      lat,
      lng,
      savedAt: new Date(parseSavedAt(entry.savedAt)).toISOString()
    };
  }
  function dedupeFavourites(list){
    const favs=Array.isArray(list)?list:[];
    const byPlaceId=new Map();
    favs.forEach((entry)=>{
      const normalized=normalizeFavouriteEntry(entry);
      if(!normalized) return;
      const existing=byPlaceId.get(normalized.placeId);
      if(!existing||parseSavedAt(normalized.savedAt)>=parseSavedAt(existing.savedAt)){
        byPlaceId.set(normalized.placeId,normalized);
      }
    });
    return Array.from(byPlaceId.values());
  }
  function loadFavourites(){
    try{
      const raw=localStorage.getItem(FAVOURITES_STORAGE_KEY);
      if(!raw) return [];
      const parsed=JSON.parse(raw);
      const deduped=dedupeFavourites(parsed);
      if(Array.isArray(parsed)&&parsed.length!==deduped.length){
        try{ localStorage.setItem(FAVOURITES_STORAGE_KEY,JSON.stringify(deduped)); } catch {}
      }
      return deduped;
    } catch {
      return [];
    }
  }
  function parseAddedAt(value){
    const dateMs=Date.parse(String(value||""));
    if(Number.isFinite(dateMs)) return dateMs;
    return Date.now();
  }
  function normalizeSaveEntry(entry){
    if(!entry||typeof entry!=="object") return null;
    const placeId=String(entry.placeId||entry.place_id||entry.id||"").trim();
    const name=String(entry.name||"").trim();
    const lat=Number(entry.lat);
    const lng=Number(entry.lng);
    if(!placeId||!name||!Number.isFinite(lat)||!Number.isFinite(lng)) return null;
    return {
      placeId,
      name,
      address:String(entry.address||entry.suburb||entry.vicinity||"").trim(),
      lat,
      lng,
      addedAt:new Date(parseAddedAt(entry.addedAt)).toISOString()
    };
  }
  function dedupeSaves(list){
    const items=Array.isArray(list)?list:[];
    const byPlaceId=new Map();
    items.forEach((entry)=>{
      const normalized=normalizeSaveEntry(entry);
      if(!normalized) return;
      const existing=byPlaceId.get(normalized.placeId);
      if(!existing||parseAddedAt(normalized.addedAt)>=parseAddedAt(existing.addedAt)){
        byPlaceId.set(normalized.placeId,normalized);
      }
    });
    return Array.from(byPlaceId.values());
  }
  function loadSaves(){
    try{
      const raw=localStorage.getItem(SUNNY_SAVES_STORAGE_KEY);
      if(!raw) return [];
      const parsed=JSON.parse(raw);
      const deduped=dedupeSaves(parsed);
      if(Array.isArray(parsed)&&parsed.length!==deduped.length){
        try{ localStorage.setItem(SUNNY_SAVES_STORAGE_KEY,JSON.stringify(deduped)); } catch {}
      }
      return deduped;
    } catch {
      return [];
    }
  }
  function saveSaves(list){
    const normalized=dedupeSaves(list);
    try{
      localStorage.setItem(SUNNY_SAVES_STORAGE_KEY,JSON.stringify(normalized));
      return true;
    } catch {
      showAppToast("Wishlist unavailable on this device right now");
      return false;
    }
  }
  function isSaved(placeId){
    const id=normalizePlaceId(placeId);
    if(!id) return false;
    return savesList.some((entry)=>entry.placeId===id);
  }
  function normalizePlaceId(value){
    if(value&&typeof value==="object"){
      return String(value.place_id||value.placeId||value.id||"").trim();
    }
    return String(value||"").trim();
  }
  function createWishlistBookmarkIcon(){
    const icon=document.createElement("span");
    icon.className="venue-card__save-icon";
    icon.setAttribute("aria-hidden","true");
    icon.innerHTML='<svg viewBox="0 0 24 24" focusable="false"><path d="M6 3.75A2.25 2.25 0 0 1 8.25 1.5h7.5A2.25 2.25 0 0 1 18 3.75v18.45a.3.3 0 0 1-.47.25L12 18.4l-5.53 4.05a.3.3 0 0 1-.47-.25V3.75Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
    return icon;
  }
  function createWishlistTickIcon(){
    const icon=document.createElement("span");
    icon.className="venue-card__save-check";
    icon.setAttribute("aria-hidden","true");
    icon.innerHTML='<svg viewBox="0 0 24 24" focusable="false"><path d="M20 6 9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    return icon;
  }
  // Venue card attribute icons — sourced ONLY from the `venue_attributes` table
  // (populated by the offline Apify enrichment pipeline). Never inferred, never
  // backed by a live Google Places call — that's what made the earlier dog icon
  // too expensive. If a venue has no row for an attribute, no icon is shown; we
  // never guess or default to "not present" vs "unknown" the wrong way.
  // Priority order also doubles as the cap: at most VENUE_ATTR_ICON_MAX icons
  // are shown per card, chosen by walking this list in order.
  const VENUE_ATTR_ICON_PRIORITY=["dogs_allowed","good_for_kids","live_music","crowd_lgbtq_friendly"];
  const VENUE_ATTR_ICON_MAX=2;
  const VENUE_ATTR_ICON_DEFS={
    dogs_allowed:{
      label:"Dog friendly",
      svg:'<svg viewBox="0 0 24 24" focusable="false" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none">'
        +'<path d="M9.4 13.4C8.1 13.3 7.0 14.6 7.2 16.3C7.3 18.4 8.5 20.5 10.2 21.3C10.9 21.6 13.1 21.6 13.8 21.3C15.5 20.5 16.7 18.4 16.8 16.3C17.0 14.6 15.9 13.3 14.6 13.4C13.8 13.1 10.2 13.1 9.4 13.4Z"/>'
        +'<ellipse cx="9.3" cy="8.6" rx="1.7" ry="2.15"/>'
        +'<ellipse cx="14.7" cy="8.6" rx="1.7" ry="2.15"/>'
        +'<ellipse cx="5.5" cy="11.4" rx="1.5" ry="1.9"/>'
        +'<ellipse cx="18.5" cy="11.4" rx="1.5" ry="1.9"/>'
        +'</svg>'
    },
    good_for_kids:{
      label:"Good for kids",
      svg:'<svg viewBox="0 0 24 24" focusable="false">'
        +'<circle cx="7.5" cy="6" r="1.9" fill="none" stroke="currentColor" stroke-width="1.6"/>'
        +'<path d="M4.3 17.5v-3.8c0-2.2 1.4-3.7 3.2-3.7s3.2 1.5 3.2 3.7v3.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>'
        +'<circle cx="16.3" cy="9.3" r="1.4" fill="none" stroke="currentColor" stroke-width="1.5"/>'
        +'<path d="M14 17.5v-2.9c0-1.6 1-2.7 2.3-2.7s2.3 1.1 2.3 2.7v2.9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>'
        +'</svg>'
    },
    live_music:{
      label:"Live music",
      svg:'<svg viewBox="0 0 24 24" focusable="false">'
        +'<path d="M9 18V5.5l10-2v12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>'
        +'<circle cx="6.5" cy="18" r="2.5" fill="none" stroke="currentColor" stroke-width="1.6"/>'
        +'<circle cx="16.5" cy="16" r="2.5" fill="none" stroke="currentColor" stroke-width="1.6"/>'
        +'</svg>'
    },
    crowd_lgbtq_friendly:{
      label:"LGBTQ+ friendly",
      svg:'<svg viewBox="0 0 34 22" focusable="false">'
        +'<rect x="1" y="1" width="32" height="20" rx="4" fill="none" stroke="currentColor" stroke-width="1.5"/>'
        +'<rect x="4" y="4" width="12" height="2.33" fill="#ef4444"/>'
        +'<rect x="4" y="6.33" width="12" height="2.33" fill="#f97316"/>'
        +'<rect x="4" y="8.67" width="12" height="2.33" fill="#eab308"/>'
        +'<rect x="4" y="11" width="12" height="2.33" fill="#22c55e"/>'
        +'<rect x="4" y="13.33" width="12" height="2.33" fill="#3b82f6"/>'
        +'<rect x="4" y="15.67" width="12" height="2.33" fill="#8b5cf6"/>'
        +'<circle cx="25" cy="11" r="6" fill="none" stroke="currentColor" stroke-width="1.4"/>'
        +'<circle cx="22.7" cy="9.3" r="0.85" fill="currentColor"/>'
        +'<circle cx="27.3" cy="9.3" r="0.85" fill="currentColor"/>'
        +'<path d="M22 12.6c.9 1.2 2.2 1.9 3 1.9s2.1-.7 3-1.9" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'
        +'</svg>'
    }
  };
  function createVenueAttrIcon(attrKey){
    const def=VENUE_ATTR_ICON_DEFS[attrKey];
    if(!def) return null;
    const el=document.createElement("span");
    el.className="venue-card__attr-icon venue-card__attr-icon--"+attrKey.replace(/_/g,"-");
    el.setAttribute("role","img");
    el.setAttribute("aria-label",def.label);
    el.title=def.label;
    el.innerHTML=def.svg;
    return el;
  }
  // Populates card.attrIconsEl by querying `venue_attributes` directly (not a
  // denormalized copy) so it always reflects the latest Apify enrichment run.
  // Fires async from showVenueCard; guards against the user swiping to a
  // different venue before the query resolves.
  async function renderVenueAttrIcons(card, placeId){
    if(!card||!card.attrIconsEl) return;
    card.attrIconsEl.innerHTML="";
    card.attrIconsEl.classList.add("hidden");
    if(!placeId) return;
    const sb=getVenueDetailsSupabase();
    if(!sb) return;
    try{
      const { data, error }=await sb.from("venue_attributes")
        .select("attribute")
        .eq("place_id",placeId)
        .eq("value",true)
        .in("attribute",VENUE_ATTR_ICON_PRIORITY);
      if(error||!data||!data.length) return;
      if(openVenueId!==placeId) return;
      const present=new Set(data.map(row=>row.attribute));
      const chosen=VENUE_ATTR_ICON_PRIORITY.filter(attr=>present.has(attr)).slice(0,VENUE_ATTR_ICON_MAX);
      if(!chosen.length) return;
      chosen.forEach(attr=>{
        const icon=createVenueAttrIcon(attr);
        if(icon) card.attrIconsEl.appendChild(icon);
      });
      card.attrIconsEl.classList.remove("hidden");
    } catch(e){ /* non-fatal — attribute icons simply stay hidden */ }
  }
  function renderWishlistButton(buttonEl,placeId){
    if(!buttonEl) return;
    const id=normalizePlaceId(placeId);
    const onWishlist=!!id&&isSaved(id);
    buttonEl.innerHTML="";
    buttonEl.appendChild(createWishlistBookmarkIcon());
    const label=document.createElement("span");
    label.className="venue-card__save-label";
    label.textContent="Wishlist";
    buttonEl.appendChild(label);
    if(onWishlist===true){
      buttonEl.appendChild(createWishlistTickIcon());
    }
    buttonEl.dataset.onWishlist=onWishlist?"1":"0";
    buttonEl.classList.toggle("is-active",onWishlist);
    buttonEl.setAttribute("aria-pressed",onWishlist?"true":"false");
  }
  function toSaveVenue(venue){
    if(!venue||typeof venue!=="object") return null;
    const placeId=normalizePlaceId(venue);
    if(!placeId) return null;
    const lat=Number(venue.lat);
    const lng=Number(venue.lng);
    if(!Number.isFinite(lat)||!Number.isFinite(lng)) return null;
    return {
      placeId,
      name:String(venue.name||"Unnamed venue").trim()||"Unnamed venue",
      address:String(venue.address||venue.suburb||venue.vicinity||venue.tags?.vicinity||venue.tags?.formatted_address||"").trim(),
      lat,
      lng,
      addedAt:new Date().toISOString()
    };
  }
  function updateVenueCardSaveButton(venueRef=openVenueId){
    const card=detailCard;
    if(!card?.saveButton) return;
    const placeId=normalizePlaceId(venueRef)||normalizePlaceId(card.currentVenue)||normalizePlaceId(openVenueId);
    renderWishlistButton(card.saveButton,placeId);
  }
  function updateSavesFab(){
    if(!savesFabButton||!savesFabBadge) return;
    const count=savesList.length;
    savesFabButton.classList.toggle("has-saves",count>0);
    savesFabBadge.textContent=String(count);
    savesFabBadge.classList.toggle("hidden",count===0);
  }
  function setSaves(nextList,{persist=true}={}){
    const next=dedupeSaves(nextList);
    savesList=next;
    if(persist&&!saveSaves(next)) return false;
    updateSavesFab();
    updateVenueCardSaveButton();
    renderSavesSheet();
    return true;
  }
  function addSave(place){
    const entry=toSaveVenue(place);
    if(!entry) return false;
    const list=savesList.filter((saved)=>saved.placeId!==entry.placeId);
    list.push(entry);
    return setSaves(list);
  }
  function removeSave(placeId){
    const id=normalizePlaceId(placeId);
    if(!id) return false;
    return setSaves(savesList.filter((saved)=>saved.placeId!==id));
  }
  function toggleSave(place){
    const placeId=normalizePlaceId(place);
    if(!placeId) return false;
    if(isSaved(placeId)) return removeSave(placeId);
    return addSave(place);
  }
  function saveFavourites(list){
    const normalized=dedupeFavourites(list);
    try{
      localStorage.setItem(FAVOURITES_STORAGE_KEY,JSON.stringify(normalized));
      return true;
    } catch {
      showAppToast("Favourites unavailable on this device right now");
      return false;
    }
  }
  function isFavourite(placeId){
    const id=normalizePlaceId(placeId);
    if(!id) return false;
    return favouritesList.some((entry)=>entry.placeId===id);
  }
  function toFavouriteVenue(venue){
    if(!venue||typeof venue!=="object") return null;
    const placeId=normalizePlaceId(venue);
    if(!placeId) return null;
    const lat=Number(venue.lat);
    const lng=Number(venue.lng);
    if(!Number.isFinite(lat)||!Number.isFinite(lng)) return null;
    return {
      placeId,
      name: String(venue.name||"Unnamed venue").trim()||"Unnamed venue",
      address: String(venue.address||venue.suburb||venue.vicinity||venue.tags?.vicinity||venue.tags?.formatted_address||"").trim(),
      lat,
      lng,
      savedAt: new Date().toISOString()
    };
  }
  function setFavourites(nextList,{persist=true}={}){
    const next=dedupeFavourites(nextList);
    favouritesList=next;
    if(persist&&!saveFavourites(next)) return false;
    updateFavouritesFab();
    updateVenueCardFavouriteButton();
    renderFavouritesSheet();
    return true;
  }
  function addFavourite(venue){
    const entry=toFavouriteVenue(venue);
    if(!entry) return false;
    const list=favouritesList.filter((fav)=>fav.placeId!==entry.placeId);
    list.push(entry);
    return setFavourites(list);
  }
  function removeFavourite(placeId){
    const id=normalizePlaceId(placeId);
    if(!id) return false;
    return setFavourites(favouritesList.filter((fav)=>fav.placeId!==id));
  }
  function updateVenueCardFavouriteButton(venueId=openVenueId){
    const card=detailCard;
    if(!card?.favouriteButton) return;
    const id=String(venueId||"").trim();
    const active=!!id&&isFavourite(id);
    card.favouriteButton.classList.toggle("is-active",active);
    card.favouriteButton.setAttribute("aria-pressed",active?"true":"false");
    card.favouriteButton.textContent=active?"♥":"♡";
  }
  function updateFavouritesFab(){
    if(!favouritesFabButton||!favouritesFabBadge) return;
    const count=favouritesList.length;
    favouritesFabButton.classList.toggle("has-favourites",count>0);
    favouritesFabButton.querySelector(".fav-fab__icon").textContent=count>0?"♥":"♡";
    favouritesFabBadge.textContent=String(count);
    favouritesFabBadge.classList.toggle("hidden",count===0);
  }
  function ensureBottomRightActions(){
    if(bottomRightActions) return bottomRightActions;
    let container=document.getElementById("bottom-right-actions");
    if(!container){
      container=document.createElement("div");
      container.id="bottom-right-actions";
      container.className="bottom-right-actions";
      document.body.appendChild(container);
    }
    bottomRightActions=container;
    return container;
  }
  function getFilterHash(){
    const includeCafes=getIncludeCafes();
    return `outdoor:${OUTDOOR_ONLY?1:0}|cafes:${includeCafes?1:0}`;
  }
  function roundToGrid(value,grid){
    return Math.round(value/grid)*grid;
  }
  function getViewportCacheKey(){
    if(!map) return "";
    const center=map.getCenter();
    const lat=roundToGrid(center.lat(),VIEWPORT_CACHE_GRID_DEG);
    const lng=roundToGrid(center.lng(),VIEWPORT_CACHE_GRID_DEG);
    return `${lat.toFixed(3)}:${lng.toFixed(3)}:${getFilterHash()}`;
  }
  function getCrawlVenueCacheKey(center,radiusMeters){
    if(!center||typeof center.lat!=="number"||typeof center.lng!=="number") return "";
    const radius=Math.round(radiusMeters || 0);
    const lat=roundToGrid(center.lat,VIEWPORT_CACHE_GRID_DEG);
    const lng=roundToGrid(center.lng,VIEWPORT_CACHE_GRID_DEG);
    return `crawl:${lat.toFixed(3)}:${lng.toFixed(3)}:r${radius}:${getFilterHash()}:includeNoOutdoor:${shouldIncludeNoOutdoorVenues()?1:0}`;
  }
  // ── Search-area cache ──────────────────────────────────────────────────────
  // Remembers every completed map search (where it was, how far it provably covered, and the
  // venues it found) in localStorage for 7 days, so panning back, reloading or returning
  // later doesn't pay Google again. Coverage rules live in js/tile-core.js (SunnyTiles).
  function getTiles(){ return window.SunnyTiles||null; }
  function loadSearchAreaCache(){
    const Tiles=getTiles();
    if(!Tiles) return;
    try{
      const raw=localStorage.getItem(SEARCH_AREA_CACHE_KEY);
      const list=raw ? JSON.parse(raw) : [];
      Tiles.pruneEntries(Array.isArray(list)?list:[]).forEach(entry=>searchAreaCache.set(entry.key,entry));
    }catch{}
    // Retire the old per-tab cache.
    try{ sessionStorage.removeItem(VIEWPORT_CACHE_SESSION_KEY); }catch{}
  }
  function saveSearchAreaCache(){
    const Tiles=getTiles();
    if(!Tiles) return;
    let list=Tiles.pruneEntries(searchAreaCache);
    // Shrink until it fits if localStorage is nearly full.
    while(list.length){
      try{ localStorage.setItem(SEARCH_AREA_CACHE_KEY,JSON.stringify(list)); return; }
      catch{ list=list.slice(0,Math.floor(list.length/2)); }
    }
    try{ localStorage.removeItem(SEARCH_AREA_CACHE_KEY); }catch{}
  }
  function compactVenueForCache(venue){
    // Photos come from the per-venue photo cache / details fetch; don't duplicate them here.
    const { photo, photos, openingHours, ...rest }=venue||{};
    return rest;
  }
  function getSearchView(bounds){
    const center=bounds.getCenter();
    const ne=bounds.getNorthEast();
    const Tiles=getTiles();
    const lat=center.lat(), lng=center.lng();
    const filterHash=getFilterHash();
    const radiusM=Tiles ? Tiles.viewRadiusM({ lat, lng },{ lat: ne.lat(), lng: ne.lng() }) : 0;
    return {
      lat, lng, radiusM, filterHash,
      zoom: map?.getZoom?.(),
      key: Tiles ? Tiles.cellKey(lat,lng,filterHash) : getViewportCacheKey()
    };
  }
  function findSearchAreaCoverage(view){
    const Tiles=getTiles();
    if(!Tiles) return null;
    return Tiles.findCoveringEntry(searchAreaCache,view);
  }
  function storeSearchArea(view,venues,nearbyDistancesM){
    const Tiles=getTiles();
    if(!Tiles||!view?.key) return null;
    const entry={
      key: view.key,
      lat: view.lat,
      lng: view.lng,
      coverRadiusM: Math.round(Tiles.coverRadiusM(nearbyDistancesM)),
      filterHash: view.filterHash,
      ts: Date.now(),
      venues: (venues||[]).map(compactVenueForCache)
    };
    searchAreaCache.set(entry.key,entry);
    saveSearchAreaCache();
    return entry;
  }
  // ── Call budget (light bot / runaway-loop guard) ─────────────────────────────
  let placesSearchBudget=null;
  let placesDetailsBudget=null;
  function makeStoredBudget(storageKey,limits){
    const Tiles=getTiles();
    if(!Tiles) return null;
    return Tiles.createCallBudget({
      limits,
      load: ()=>JSON.parse(localStorage.getItem(storageKey)||"[]"),
      save: stamps=>localStorage.setItem(storageKey,JSON.stringify(stamps))
    });
  }
  function getPlacesSearchBudget(){
    if(!placesSearchBudget) placesSearchBudget=makeStoredBudget(PLACES_SEARCH_BUDGET_KEY,getTiles()?.DEFAULT_BUDGET_LIMITS);
    return placesSearchBudget;
  }
  function getPlacesDetailsBudget(){
    if(!placesDetailsBudget) placesDetailsBudget=makeStoredBudget(PLACES_DETAILS_BUDGET_KEY,PLACES_DETAILS_BUDGET_LIMITS);
    return placesDetailsBudget;
  }
  function getCrawlVenueCacheEntry(key){
    return crawlVenueCache.get(key) || null;
  }
  function setCrawlVenueCacheEntry(key,data){
    crawlVenueCache.set(key,{ data, ts: Date.now() });
  }
  function getMarkerClustererClass(){
    return window.markerClusterer?.MarkerClusterer || window.MarkerClusterer || null;
  }
  function ensureMarkerClusterer(){
    if(markerClusterer) return markerClusterer;
    const MarkerClustererClass=getMarkerClustererClass();
    if(!MarkerClustererClass) return null;
    markerClusterer=new MarkerClustererClass({ map, markers: [] });
    return markerClusterer;
  }
  function clearMarkerClusterer(){
    if(markerClusterer){
      markerClusterer.clearMarkers();
      markerClusterer.setMap(null);
      markerClusterer=null;
    }
  }
  function toTitle(s=""){ return s ? s.replace(/\b\w/g,c=>c.toUpperCase()) : ""; }
  function ensureVenueStatus(){
    if(venueStatusEl) return venueStatusEl;
    const el=document.createElement("div");
    el.id="venueStatus";
    el.className="venue-status";
    el.hidden=true;
    el.setAttribute("aria-live","polite");
    document.body.appendChild(el);
    venueStatusEl=el;
    return el;
  }
  function showVenueStatus(state,message){
    const el=ensureVenueStatus();
    el.dataset.state=state;
    el.textContent=message;
    el.hidden=false;
    if(state==="error"){
      trackEvent("error_shown",{
        error_type:"api",
        component:"venues"
      });
    }
  }
  function hideVenueStatus(){
    if(!venueStatusEl) return;
    venueStatusEl.hidden=true;
  }

  function isSharedCrawlDebugMode(){
    try{
      const params=new URLSearchParams(window.location.search);
      return params.get("debug")==="1";
    } catch {
      return false;
    }
  }

  function isDebugShareMode(){
    try{
      const params=new URLSearchParams(window.location.search);
      return params.get("debugShare")==="1";
    } catch {
      return false;
    }
  }

  function updateDebugShareState(patch={}){
    if(!pendingSharedCrawl) pendingSharedCrawl={ token:"" };
    pendingSharedCrawl.debugState={ ...(pendingSharedCrawl.debugState||{}), ...patch };
    renderDebugSharePanel();
  }

  function ensureDebugSharePanel(){
    if(sharedCrawlDebugPanelEl) return sharedCrawlDebugPanelEl;
    const panel=document.createElement("div");
    panel.id="shared-crawl-debug";
    panel.style.position="fixed";
    panel.style.left="8px";
    panel.style.top="8px";
    panel.style.zIndex="4200";
    panel.style.maxWidth="calc(100vw - 16px)";
    panel.style.width="320px";
    panel.style.maxHeight="45vh";
    panel.style.overflow="auto";
    panel.style.background="rgba(0,0,0,0.85)";
    panel.style.color="#fff";
    panel.style.padding="10px";
    panel.style.borderRadius="10px";
    panel.style.fontSize="12px";
    panel.style.lineHeight="1.35";
    panel.style.fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace";
    panel.hidden=true;
    document.body.appendChild(panel);
    sharedCrawlDebugPanelEl=panel;
    return panel;
  }

  function renderDebugSharePanel(){
    if(!isDebugShareMode()) return;
    const panel=ensureDebugSharePanel();
    const state=pendingSharedCrawl?.debugState||{};
    const rows=[
      ["token", state.tokenPresent?"yes":"no"],
      ["tokenLength", state.tokenLength??0],
      ["decode", state.decodeStatus||"pending"],
      ["decodeMsg", state.decodeMessage||""],
      ["decodedVenueCount", state.decodedVenueCount??"-"],
      ["firstPlaceIds", Array.isArray(state.firstPlaceIds)&&state.firstPlaceIds.length ? state.firstPlaceIds.join(", ") : "-"],
      ["hydration", state.hydrationStatus||"idle"],
      ["hydratedCount", state.hydratedCount??"-"],
      ["failedCount", state.failedCount??"-"],
      ["failureStatuses", Array.isArray(state.failureStatuses)&&state.failureStatuses.length ? state.failureStatuses.join(", ") : "-"],
      ["failures", Array.isArray(state.failures)&&state.failures.length ? state.failures.slice(0,8).join(" | ") : "-"]
    ];
    panel.innerHTML=`<strong>Shared crawl debug</strong><br>${rows.map(([k,v])=>`${k}: ${String(v)}`).join("<br>")}`;
    panel.hidden=false;
  }

  function ensureSharedCrawlOverlay(){
    if(sharedCrawlOverlayEl) return sharedCrawlOverlayEl;
    const el=document.createElement("div");
    el.id="shared-crawl-overlay";
    el.style.position="fixed";
    el.style.inset="0";
    el.style.zIndex="4000";
    el.style.background="rgba(17,17,17,0.78)";
    el.style.display="flex";
    el.style.alignItems="center";
    el.style.justifyContent="center";
    el.style.padding="24px";
    el.style.color="#fff";
    el.style.textAlign="center";
    el.style.fontSize="1rem";
    el.hidden=true;
    document.body.appendChild(el);
    sharedCrawlOverlayEl=el;
    return el;
  }

  function showSharedCrawlOverlay(message,{ isError=false, actions=[] }={}){
    const el=ensureSharedCrawlOverlay();
    el.innerHTML="";
    const panel=document.createElement("div");
    panel.style.maxWidth="420px";
    panel.style.background="#111";
    panel.style.border="1px solid rgba(255,255,255,0.2)";
    panel.style.borderRadius="14px";
    panel.style.padding="20px";
    panel.style.boxShadow="0 12px 30px rgba(0,0,0,0.3)";
    const msg=document.createElement("div");
    msg.textContent=message;
    msg.style.fontWeight="600";
    msg.style.marginBottom=actions.length?"14px":"0";
    if(isError) msg.style.color="#ffb4b4";
    panel.appendChild(msg);
    if(actions.length){
      const actionsWrap=document.createElement("div");
      actionsWrap.style.display="flex";
      actionsWrap.style.gap="8px";
      actionsWrap.style.justifyContent="center";
      actions.forEach((action)=>{
        const button=document.createElement("button");
        button.type="button";
        button.textContent=action.label;
        button.style.border="0";
        button.style.borderRadius="10px";
        button.style.padding="10px 14px";
        button.style.fontWeight="700";
        button.style.cursor="pointer";
        button.addEventListener("click",()=>action.onClick?.());
        actionsWrap.appendChild(button);
      });
      panel.appendChild(actionsWrap);
    }
    el.appendChild(panel);
    el.hidden=false;
  }

  function hideSharedCrawlOverlay(){
    if(!sharedCrawlOverlayEl) return;
    sharedCrawlOverlayEl.hidden=true;
  }

  function logSharedLoaderDebug(message,meta={}){
    if(!isDebugShareMode()) return;
    console.log(`[SharedCrawlLoader] ${message}`,meta);
  }

  function ensureSharedCrawlLoadingController(){
    if(sharedCrawlLoadingController) return sharedCrawlLoadingController;
    let activeHandle=null;
    let counter=0;
    const findLoaderNodes=()=>Array.from(document.querySelectorAll('#shared-crawl-loading, [data-shared-crawl-loading="1"]'));
    const removeLoaderNodes=()=>{
      findLoaderNodes().forEach((node)=>node.remove());
    };
    const show=()=>{
      const replaced=activeHandle;
      if(replaced){
        removeLoaderNodes();
        activeHandle=null;
        logSharedLoaderDebug('dismiss',{ reason:'replaced', handle:replaced });
      }
      counter+=1;
      const handle=`shared-loader-${counter}`;
      const el=document.createElement('div');
      el.id='shared-crawl-loading';
      el.dataset.sharedCrawlLoading='1';
      el.dataset.handle=handle;
      el.style.position='fixed';
      el.style.inset='0';
      el.style.zIndex='4050';
      el.style.display='flex';
      el.style.alignItems='center';
      el.style.justifyContent='center';
      el.style.background='rgba(17,17,17,0.78)';
      el.style.color='#fff';
      el.style.padding='24px';
      el.style.textAlign='center';
      el.style.fontWeight='700';
      el.textContent='Loading shared crawl...';
      document.body.appendChild(el);
      showVenueStatus('loading','Loading shared crawl…');
      activeHandle=handle;
      logSharedLoaderDebug('show',{ handle });
      return handle;
    };
    const dismiss=(handle,reason='dismissed')=>{
      if(handle&&activeHandle&&handle!==activeHandle) return;
      const previous=activeHandle;
      removeLoaderNodes();
      if(venueStatusEl&&String(venueStatusEl.textContent||'').includes('Loading shared crawl')) hideVenueStatus();
      activeHandle=null;
      logSharedLoaderDebug('dismiss',{ reason, handle:previous||handle||null });
      const lingering=findLoaderNodes();
      if(lingering.length){
        lingering.forEach((node)=>node.remove());
        logSharedLoaderDebug('force-removed stuck loader node',{ reason, lingeringCount:lingering.length });
      }
      setTimeout(()=>{
        const stale=findLoaderNodes();
        if(stale.length){
          stale.forEach((node)=>node.remove());
          logSharedLoaderDebug('watchdog force-removed stuck loader node',{ reason, lingeringCount:stale.length });
        }
      },1000);
    };
    const dismissAll=(reason='dismiss_all')=>dismiss(null,reason);
    const isVisible=()=>!!activeHandle&&findLoaderNodes().length>0;
    const getActiveHandle=()=>activeHandle;
    sharedCrawlLoadingController={ show, dismiss, dismissAll, isVisible, getActiveHandle };
    return sharedCrawlLoadingController;
  }

  function showSharedCrawlLoading(){
    return ensureSharedCrawlLoadingController().show();
  }

  function hideSharedCrawlLoading(handle,reason='dismissed'){
    ensureSharedCrawlLoadingController().dismiss(handle,reason);
  }

  function dismissAllSharedCrawlLoading(reason='dismiss_all'){
    ensureSharedCrawlLoadingController().dismissAll(reason);
  }

  function wasOpenedFromSharedCrawlLink(){
    const params=new URLSearchParams(window.location.search);
    return !!(params.get("c")||params.get("crawl"));
  }

  function closeSharedCrawlInvite(reason="dismissed"){
    if(sharedCrawlInviteDismissTimer){
      clearTimeout(sharedCrawlInviteDismissTimer);
      sharedCrawlInviteDismissTimer=null;
    }
    if(typeof sharedCrawlInviteCleanup==="function"){
      sharedCrawlInviteCleanup();
      sharedCrawlInviteCleanup=null;
    }
    if(!sharedCrawlInviteEl) return;
    sharedCrawlInviteEl.remove();
    sharedCrawlInviteEl=null;
    if(reason){
      logSharedLoaderDebug("invite_dismiss",{ reason });
    }
  }

  function showSharedCrawlInvite(originLabel=""){
    if(sharedCrawlInviteEl||!wasOpenedFromSharedCrawlLink()) return;
    if(!crawlState?.venues?.length) return;
    const wrapper=document.createElement("div");
    wrapper.className="shared-crawl-invite";
    wrapper.innerHTML=`
      <div class="shared-crawl-invite__backdrop" data-action="close"></div>
      <div class="shared-crawl-invite__card" role="dialog" aria-modal="true" aria-labelledby="shared-crawl-invite-title" aria-describedby="shared-crawl-invite-body" tabindex="-1">
        <h2 class="shared-crawl-invite__title" id="shared-crawl-invite-title">Come join my pub crawl I planned on Sunny!</h2>
        <p class="shared-crawl-invite__body" id="shared-crawl-invite-body">Here’s the route — tap a venue for details, or start navigating.</p>
        ${originLabel?`<p class="shared-crawl-invite__meta">Starting near ${originLabel}</p>`:""}
        <div class="shared-crawl-invite__actions">
          <button type="button" class="shared-crawl-invite__btn shared-crawl-invite__btn--primary" data-action="go">Let’s go</button>
          <button type="button" class="shared-crawl-invite__btn shared-crawl-invite__btn--secondary" data-action="close">Close</button>
        </div>
      </div>
    `;
    const onClick=(event)=>{
      const action=event.target?.closest?.("[data-action]")?.dataset?.action;
      if(action==="go"||action==="close") closeSharedCrawlInvite(action);
    };
    const onKeyDown=(event)=>{
      if(event.key!=="Escape") return;
      event.preventDefault();
      closeSharedCrawlInvite("escape");
    };
    wrapper.addEventListener("click",onClick);
    window.addEventListener("keydown",onKeyDown);
    sharedCrawlInviteCleanup=()=>{
      wrapper.removeEventListener("click",onClick);
      window.removeEventListener("keydown",onKeyDown);
    };
    document.body.appendChild(wrapper);
    sharedCrawlInviteEl=wrapper;
    wrapper.querySelector(".shared-crawl-invite__card")?.focus();
    sharedCrawlInviteDismissTimer=setTimeout(()=>closeSharedCrawlInvite("auto"),SHARED_CRAWL_INVITE_AUTO_DISMISS_MS);
  }

  // Distance
  function haversine(a,b,c,d){ const R=6371,toRad=x=>x*Math.PI/180; const dLat=toRad(c-a), dLon=toRad(d-b);
    const A=Math.sin(dLat/2)**2+Math.cos(toRad(a))*Math.cos(toRad(c))*Math.sin(dLon/2)**2;
    const C=2*Math.atan2(Math.sqrt(A),Math.sqrt(1-A)); return R*C; }
  function haversineMeters(a,b,c,d){
    const km=haversine(a,b,c,d);
    return Number.isFinite(km) ? km*1000 : NaN;
  }
  function isValidCoord(lat,lng){
    return Number.isFinite(lat)&&Number.isFinite(lng);
  }
  function formatDistanceKm(km){ return km<1 ? `${Math.round(km*1000)} m` : `${km.toFixed(1)} km`; }

  function loadIncludeNoOutdoorPreference(){
    try{
      return localStorage.getItem(INCLUDE_NO_OUTDOOR_STORAGE_KEY)==="1";
    } catch {
      return false;
    }
  }
  function persistIncludeNoOutdoorPreference(value){
    includeNoOutdoorVenues=!!value;
    try{
      localStorage.setItem(INCLUDE_NO_OUTDOOR_STORAGE_KEY,includeNoOutdoorVenues?"1":"0");
    } catch {}
  }
  function shouldIncludeNoOutdoorVenues(){
    return !!includeNoOutdoorVenues;
  }
  function loadInitialLocationView(){
    try{
      const raw=localStorage.getItem(INITIAL_LOCATION_VIEW_STORAGE_KEY);
      if(!raw) return null;
      const parsed=JSON.parse(raw);
      if(!parsed||!Number.isFinite(parsed?.center?.lat)||!Number.isFinite(parsed?.center?.lng)) return null;
      const zoom=Number.isFinite(parsed?.zoom) ? parsed.zoom : 13;
      return { center:{ lat:parsed.center.lat, lng:parsed.center.lng }, zoom };
    } catch {
      return null;
    }
  }
  function saveInitialLocationView(view){
    initialLocationView=view;
    try{ localStorage.setItem(INITIAL_LOCATION_VIEW_STORAGE_KEY,JSON.stringify(view)); } catch {}
  }
  function setInitialLocationViewFromMap({ force=false }={}){
    if(!map) return;
    if(initialLocationView&&!force) return;
    const center=map.getCenter();
    if(!center) return;
    const zoom=map.getZoom();
    saveInitialLocationView({ center:{ lat:center.lat(), lng:center.lng() }, zoom: Number.isFinite(zoom)?zoom:13 });
  }
  function waitForMapIdle(mapInstance=map,timeoutMs=1500){
    if(!mapInstance) return Promise.resolve();
    return new Promise((resolve)=>{
      let done=false;
      const finish=()=>{ if(done) return; done=true; resolve(); };
      google.maps.event.addListenerOnce(mapInstance,"idle",finish);
      setTimeout(finish,timeoutMs);
    });
  }
  async function restoreInitialLocationViewForRefresh(){
    const existed=!!initialLocationView;
    const currentZoom=map?.getZoom?.() ?? null;
    let restoredZoom=currentZoom;
    if(map&&initialLocationView?.center&&Number.isFinite(initialLocationView?.zoom)){
      map.setCenter(initialLocationView.center);
      map.setZoom(initialLocationView.zoom);
      restoredZoom=initialLocationView.zoom;
      await waitForMapIdle();
      return { existed, currentZoom, restoredZoom, fallback:false };
    }
    if(map){
      const fallbackZoom=Math.max(10,Math.min(16,(Number.isFinite(currentZoom)?currentZoom:13)-2));
      map.setZoom(fallbackZoom);
      restoredZoom=fallbackZoom;
      await waitForMapIdle();
    }
    return { existed, currentZoom, restoredZoom, fallback:true };
  }

  async function loadVenuesForCurrentBounds(){
    await loadVisibleTiles({ immediate: true });
    return getVenuesInViewSnapshot().slice();
  }

  function formatAddress(tags={}){
    if(tags["addr:full"]) return tags["addr:full"];
    const hn=tags["addr:housenumber"]||"";
    const street=tags["addr:street"]||tags["addr:place"]||"";
    const city=tags["addr:city"]||tags["addr:suburb"]||tags["addr:municipality"]||"";
    const streetLine=[hn,street].filter(Boolean).join(" ").trim();
    return [streetLine,city].filter(Boolean).join(", ");
  }
  function getVenueDistanceMeters(venue){
    if(!venue||!userLocation) return null;
    if(!Number.isFinite(venue.lat)||!Number.isFinite(venue.lng)) return null;
    if(!Number.isFinite(userLocation.lat)||!Number.isFinite(userLocation.lng)) return null;
    const distance=haversineMeters(userLocation.lat,userLocation.lng,venue.lat,venue.lng);
    return Number.isFinite(distance) ? Math.round(distance) : null;
  }
  function trackVenueCardOpened(card,venue,cta){
    if(!card||!venue) return;
    const isAlreadyOpen=!card.container.classList.contains("hidden") && card.container.dataset.venueId===venue.id;
    if(isAlreadyOpen) return;
    const payload={
      venue_id: String(venue.id || ""),
      venue_name: venue.name || "",
      provider: MAP_PROVIDER
    };
    const distanceMeters=getVenueDistanceMeters(venue);
    if(Number.isFinite(distanceMeters)) payload.distance_m=distanceMeters;
    if(typeof venue.openNow==="boolean") payload.is_open=venue.openNow;
    const exp=window.SunnyCardActions;
    const expMeta=exp&&typeof exp.expMeta==="function"
      ? exp.expMeta(exp.modeFromCta(cta||getVenueCtaFor(venue)))
      : {};
    trackEvent("venue_card_opened",{ ...payload, ...expMeta });
  }
  function getVenueCtaFor(venue){
    return window.SunnyVenueCta?.getVenueCta
      ? window.SunnyVenueCta.getVenueCta(getVenueStraightLineKm(venue))
      : { mode:"none", line:null, primary:null, distanceKm:null, walkMin:null };
  }
  // Experiment card_actions_v1 keys (exp_id, exp_variant, exp_forced, exp_sticky,
  // internal, near). Uses the mode the card was rendered in when it's showing this
  // venue, otherwise works it out the same way showVenueCard does. {} when the
  // experiment is off or js/card-actions-core.js didn't load.
  function getCardExpMeta(card,venue){
    const exp=window.SunnyCardActions;
    if(!exp||typeof exp.expMeta!=="function") return {};
    const state=card&&card.currentVenue===venue&&card.ctaState;
    const mode=state&&state.mode ? state.mode : exp.modeFromCta(getVenueCtaFor(venue));
    return exp.expMeta(mode);
  }
  function trackVenueAction(action,venue,extra){
    if(!venue||!action) return;
    const payload={
      venue_id: String(venue.id || ""),
      venue_name: venue.name || "",
      action,
      provider: MAP_PROVIDER
    };
    const distanceMeters=getVenueDistanceMeters(venue);
    if(Number.isFinite(distanceMeters)) payload.distance_m=distanceMeters;
    if(action==="directions"||action==="uber"){
      const state=(detailCard&&detailCard.currentVenue===venue&&detailCard.ctaState)||{ primary:null, distanceKm:null };
      payload.primary=state.primary===action;
      payload.distance_km=Number.isFinite(state.distanceKm)?state.distanceKm:null;
      // Taps in the experiment's action section: which element, and whether it was
      // the highlighted row / the big button.
      if(extra&&extra.slot){
        payload.slot=extra.slot;
        payload.primary=!!extra.primary;
      }
    }
    Object.assign(payload,getCardExpMeta(detailCard,venue));
    // These taps open another app, so send with keepalive before the link opens.
    trackEvent("venue_action_clicked",payload,{ transport:"beacon" });
  }
  // Straight-line km from the user to the venue, or null when location isn't shared.
  function getVenueStraightLineKm(venue){
    if(!venue||!userLocation) return null;
    if(!isValidCoord(userLocation.lat,userLocation.lng)||!isValidCoord(venue.lat,venue.lng)) return null;
    const km=haversine(userLocation.lat,userLocation.lng,venue.lat,venue.lng);
    return Number.isFinite(km) ? km : null;
  }
  function clearLocationWatch(){
    if(locationWatchId!==null){ navigator.geolocation.clearWatch(locationWatchId); locationWatchId=null; }
    if(locationWatchTimer){ clearTimeout(locationWatchTimer); locationWatchTimer=null; }
  }
  function formatTime(date){
    if(!(date instanceof Date)) return "";
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  function formatTimeRange(start,end){
    if(!(start instanceof Date) || !(end instanceof Date)) return "";
    return `${formatTime(start)} - ${formatTime(end)}`;
  }
  function estimateUberFare(distanceKm){
    const base=8;
    const perKm=2.2;
    const estimate=base + perKm * Math.max(distanceKm,0.2);
    return Math.round(estimate);
  }
  function buildStartDateFromInput(timeValue){
    if(!timeValue) return new Date();
    const [hour,minute]=timeValue.split(":").map(Number);
    const now=new Date();
    if(Number.isNaN(hour)||Number.isNaN(minute)) return now;
    const next=new Date(now.getFullYear(),now.getMonth(),now.getDate(),hour,minute,0,0);
    if(next.getTime()<now.getTime()) next.setDate(next.getDate()+1);
    return next;
  }
 
  // Ratings
  const RATING_STORAGE_KEY = "sunny-outdoor-ratings";
  let ratingStore = loadLocal(RATING_STORAGE_KEY) || {};
  if (!ratingStore || typeof ratingStore !== "object") ratingStore = {};

  function getRatingEntry(venueId){
    const entry = ratingStore && typeof ratingStore === "object" ? ratingStore[venueId] : null;
    if(!entry || typeof entry !== "object") return { total:0, count:0, rated:false };
    const { total=0, count=0, rated=false } = entry;
    return { total, count, rated:!!rated };
  }
  function persistRatings(){
    saveLocal(RATING_STORAGE_KEY, ratingStore);
  }
  function recordRating(venueId,value){
    if(!venueId||!value) return;
    const current=getRatingEntry(venueId);
    if(current.rated) return;
    const next={ total: current.total + value, count: current.count + 1, rated:true };
    ratingStore={ ...ratingStore, [venueId]: next };
    persistRatings();
    if(openVenueId===venueId) renderVenueRatingSummary(venueId);
  }
  function renderVenueRatingSummary(venueId){
    if(!detailCard||!detailCard.ratingDisplay) return;
    const { total, count, rated } = getRatingEntry(venueId);
    const average = count ? total / count : null;
    const stars=detailCard.ratingDisplay.querySelectorAll(".rating-star--display");
    const label=detailCard.ratingDisplay.querySelector(".rating-display__label");
    const rateBtns=(detailCard.rateButtons&&detailCard.rateButtons.length)?detailCard.rateButtons:(detailCard.rateButton?[detailCard.rateButton]:[]);
    if(rateBtns.length){
      rateBtns.forEach(btn=>{
        btn.disabled=!!rated;
        btn.textContent=rated?"Rated":"Rate";
      });
    }
    if(count>=10 && average!==null){
      const filled=Math.round(average);
      detailCard.ratingDisplay.classList.remove("hidden");
      stars.forEach(star=>{
        const value=Number(star.dataset.value);
        star.classList.toggle("is-active",value<=filled);
      });
      if(label) label.textContent=`${average.toFixed(1)} (${count})`;
      detailCard.ratingDisplay.setAttribute("aria-label",`Outdoor area rating ${average.toFixed(1)} out of 5 from ${count} ratings`);
    } else {
      detailCard.ratingDisplay.classList.add("hidden");
      stars.forEach(star=>star.classList.remove("is-active"));
      if(label) label.textContent="";
      detailCard.ratingDisplay.removeAttribute("aria-label");
    }
  }
  function stripLegacyRating(root){
    if(!root) return;
    const legacyTitles=Array.from(root.querySelectorAll(".venue-card__section-title")).filter(el=>/rating/i.test(el.textContent||""));
    legacyTitles.forEach(el=>el.remove());
    const legacyRows=root.querySelectorAll(".venue-card__rating-row");
    legacyRows.forEach(el=>el.remove());
    Array.from(root.querySelectorAll("button")).forEach(btn=>{
      if(/rate outdoor area/i.test(btn.textContent||"")) btn.remove();
    });
    Array.from(root.querySelectorAll("*")).forEach(el=>{
      if(/rating coming soon/i.test(el.textContent||"")) el.remove();
    });
  }
  function resolveLocation({ centering=false }={}){
    if(locationResolved) return;
    locationResolved=true;
    if(pendingSearch){
      pendingSearch=false;
      if(centering&&map){
        // The map is about to pan to the user's location, and that pan's "idle" runs the
        // first search there. Searching the default view first would pay for a 4–5 call
        // Places bundle the user never sees. Fallback in case the pan doesn't fire idle.
        hasInitialMapLoad=false;
        setTimeout(()=>{
          if(hasInitialMapLoad) return;
          hasInitialMapLoad=true;
          loadVisibleTiles({ immediate: true });
        },2500);
        return;
      }
      hasInitialMapLoad=true;
      loadVisibleTiles({ immediate: true });
    }
  }
  function centerOnUserIfAvailable(targetZoom=15,{force=false}={}){
    if(!map||!userLocation) return;
    if(hasCenteredOnUser&&!force) return;
    const zoom=Math.max(map.getZoom(),targetZoom);
    panToLocation(userLocation.lat,userLocation.lng,zoom);
    setInitialLocationViewFromMap();
    hasCenteredOnUser=true;
  }
  function panToLocation(lat,lng,zoom=null){
    if(!map) return;
    map.panTo({lat,lng});
    if(typeof zoom==="number") map.setZoom(zoom);
  }
  // Renders the "you are here" blue dot from the location we already have via
  // navigator.geolocation. Reuses a single Marker/Circle across updates and adds
  // no billable Google Maps requests (overlays are free once the map is loaded).
  function updateUserLocationMarker(lat,lng,accuracy=null){
    if(!map||typeof google==="undefined"||!google.maps) return;
    if(!Number.isFinite(lat)||!Number.isFinite(lng)) return;
    const position={lat,lng};
    if(!userLocationMarker){
      userLocationMarker=new google.maps.Marker({
        map,
        position,
        clickable:false,
        optimized:false,
        zIndex:10000,
        title:"Your location",
        icon:{
          path:google.maps.SymbolPath.CIRCLE,
          scale:7,
          fillColor:"#1a73e8",
          fillOpacity:1,
          strokeColor:"#ffffff",
          strokeWeight:3
        }
      });
    } else {
      userLocationMarker.setPosition(position);
      if(userLocationMarker.getMap()!==map) userLocationMarker.setMap(map);
    }
    if(Number.isFinite(accuracy)&&accuracy>0){
      if(!userLocationAccuracyCircle){
        userLocationAccuracyCircle=new google.maps.Circle({
          map,
          center:position,
          radius:accuracy,
          clickable:false,
          strokeColor:"#1a73e8",
          strokeOpacity:0.4,
          strokeWeight:1,
          fillColor:"#1a73e8",
          fillOpacity:0.12,
          zIndex:9999
        });
      } else {
        userLocationAccuracyCircle.setCenter(position);
        userLocationAccuracyCircle.setRadius(accuracy);
        if(userLocationAccuracyCircle.getMap()!==map) userLocationAccuracyCircle.setMap(map);
      }
    }
  }
  function acceptAccurateLocation(p,{shouldCenter=false,forceCenter=false,onComplete=null}={}){
    if(!p||!p.coords){ resolveLocation(); if(onComplete) onComplete(); return false; }
    const {latitude,longitude,accuracy}=p.coords;
    if(typeof accuracy==="number"&&accuracy>DESIRED_LOCATION_ACCURACY_METERS){
      if(locationWatchId===null&&navigator.geolocation.watchPosition){
        locationWatchId=navigator.geolocation.watchPosition(
          (next)=>acceptAccurateLocation(next,{shouldCenter,onComplete}),
          ()=>{ clearLocationWatch(); resolveLocation(); if(onComplete) onComplete(); },
          {enableHighAccuracy:true,timeout:20000,maximumAge:0}
        );
        locationWatchTimer=setTimeout(()=>{
          clearLocationWatch();
          resolveLocation();
          if(onComplete) onComplete();
        },MAX_LOCATION_WAIT_MS);
      } else {
        if(onComplete) onComplete();
        if(!navigator.geolocation.watchPosition&&userLocation===null) userLocation=false;
      }
      return false;
    }
    clearLocationWatch();
    userLocation={lat:latitude,lng:longitude};
    updateUserLocationMarker(latitude,longitude,accuracy);
    resolveLocation({ centering: shouldCenter&&!!map&&(!hasCenteredOnUser||forceCenter) });
    if(shouldCenter) centerOnUserIfAvailable(15,{force:forceCenter});
    if(onComplete) onComplete();
    return true;
  }
  function requestUserLocationOnce(){
    if(userLocation!==null) return;
    if(!navigator.geolocation){ userLocation=false; resolveLocation(); return; }
    const opts={enableHighAccuracy:true,timeout:8000,maximumAge:0};
    const handleFailure=()=>{ clearLocationWatch(); if(userLocation===null) userLocation=false; resolveLocation(); };
    const handleSuccess=(p)=>{
      if(!acceptAccurateLocation(p,{shouldCenter:true})) return;
    };
    navigator.geolocation.getCurrentPosition(handleSuccess,handleFailure,opts);
  }

  // Sun
  function sunPosition(lat,lng,date=new Date()){
    const rad=Math.PI/180,deg=180/Math.PI,J1970=2440588,J2000=2451545,dayMs=86400000;
    const toJulian=d=>d/dayMs-0.5+J1970, d=toJulian(date.getTime())-J2000;
    const M=rad*(357.5291+0.98560028*d), C=rad*(1.9148*Math.sin(M)+0.02*Math.sin(2*M)+0.0003*Math.sin(3*M));
    const P=rad*102.9372, L=M+C+P+Math.PI, e=rad*23.4397;
    const sinDec=Math.sin(e)*Math.sin(L), dec=Math.asin(sinDec), lw=rad*-lng, phi=rad*lat;
    const theta=rad*(280.16+360.9856235*d)-lw, H=theta-L;
    const altitude=Math.asin(Math.sin(phi)*Math.sin(dec)+Math.cos(phi)*Math.cos(dec)*Math.cos(H));
    const azimuth=Math.atan2(Math.sin(H),Math.cos(H)*Math.sin(phi)-Math.tan(dec)*Math.cos(phi));
    return { azimuthDeg:(azimuth*deg+180)%360, altitudeDeg:altitude*deg };
  }
  function sunBadge(lat,lng){ const alt=sunPosition(lat,lng).altitudeDeg; if(alt>=45) return{icon:"☀️",label:"Full sun"}; if(alt>=15) return{icon:"🌤️",label:"Partial sun"}; return{icon:"⛅",label:"Low sun"}; }

  const WEATHER_CACHE_TTL_MS = 1000 * 60 * 10;
  const weatherCache = new Map();
  async function fetchWeather(lat,lng){
    const key = `${lat.toFixed(2)},${lng.toFixed(2)}`;
    const cached = weatherCache.get(key);
    if (cached && Date.now() - cached.t < WEATHER_CACHE_TTL_MS) return cached.v;
    const params = new URLSearchParams({
      latitude: lat,
      longitude: lng,
      current: "temperature_2m,weather_code"
    });
    try {
      const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params.toString()}`);
      if (!res.ok) throw new Error("Weather request failed");
      const json = await res.json();
      const current = json && json.current;
      if (!current) throw new Error("Weather payload missing current data");
      const temp = typeof current.temperature_2m === "number" ? Math.round(current.temperature_2m) : null;
      const code = typeof current.weather_code === "number" ? current.weather_code : null;
      const icon = weatherIconForCode(code);
      const value = { tempC: temp, icon: icon.icon, label: icon.label };
      weatherCache.set(key, { v: value, t: Date.now() });
      return value;
    } catch (err) {
      console.warn("Weather fetch failed", err);
      const fallback = { tempC: null, icon: "☁️", label: "Weather unavailable" };
      weatherCache.set(key, { v: fallback, t: Date.now() });
      return fallback;
    }
  }
  function weatherIconForCode(code){
    if (code === 0 || code === 1) return { icon: "☀️", label: "Sunny" };
    if (code === 2 || code === 3) return { icon: "🌤️", label: "Partly cloudy" };
    return { icon: "☁️", label: "Cloudy" };
  }
  function formatCurrentWeatherChipLabel(sunLabel,tempC){
    const cleanSunLabel=typeof sunLabel==="string"?sunLabel.trim():"";
    const hasSunLabel=!!cleanSunLabel;
    const hasTemp=typeof tempC==="number"&&Number.isFinite(tempC);
    if(!hasSunLabel&&!hasTemp) return "";
    if(hasSunLabel&&hasTemp) return `${cleanSunLabel} · ${tempC}°C`;
    if(hasSunLabel) return cleanSunLabel;
    return `Weather · ${tempC}°C`;
  }
  async function populateCombinedWeatherChip(chip,lat,lng,sun){
    if(!chip) return;
    const currentIcon=chip.querySelector(".chip-emoji");
    const currentLabel=chip.querySelector(".chip-label");
    if(!currentIcon||!currentLabel) return;
    currentIcon.textContent=(sun&&sun.icon)||"☀️";
    currentLabel.textContent=formatCurrentWeatherChipLabel(sun?.label,null);
    const requestToken=String(Date.now()+Math.random());
    chip.dataset.weatherRequestToken=requestToken;
    const data=await fetchWeather(lat,lng);
    if(chip.dataset.weatherRequestToken!==requestToken) return;
    const formattedLabel=formatCurrentWeatherChipLabel(sun?.label,data?.tempC);
    if(!formattedLabel){
      chip.classList.add("hidden");
      chip.style.display="none";
      return;
    }
    currentLabel.textContent=formattedLabel;
    chip.classList.remove("hidden");
    chip.style.display="inline-flex";
  }

  // Hours
  const DAY_MAP=["Su","Mo","Tu","We","Th","Fr","Sa"];
  function parseOpenStatus(openingHours){
    if(!openingHours) return {status:"Unknown",tone:"muted"};
    const s=String(openingHours).trim();
    if(/24.?7/i.test(s)) return {status:"Open now",tone:"good"};
    const now=new Date(), day=DAY_MAP[now.getDay()], rules=s.split(/\s*;\s*/);
    const dayMatches=(rule,d)=>{
      rule=rule.replace(/Mon/gi,"Mo").replace(/Tue/gi,"Tu").replace(/Wed/gi,"We").replace(/Thu/gi,"Th").replace(/Fri/gi,"Fr").replace(/Sat/gi,"Sa").replace(/Sun/gi,"Su");
      if(/daily|every ?day|mo-su/i.test(rule)) return true;
      const m=rule.match(/\b(Mo|Tu|We|Th|Fr|Sa|Su)\s*-\s*(Mo|Tu|We|Th|Fr|Sa|Su)\b/i);
      if(m){ const s=DAY_MAP.indexOf(m[1]), e=DAY_MAP.indexOf(m[2]), i=DAY_MAP.indexOf(d); return s<=e ? i>=s&&i<=e : (i>=s||i<=e); }
      return new RegExp(`\\b${d}\\b`,"i").test(rule);
    };
    let todays=null; for(const r of rules){ if(dayMatches(r,day)){ todays=r; break; } } if(!todays) todays=s;
    const ranges=[]; todays.replace(/(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/g,(_,a,b)=>{ranges.push([a,b]); return _;});
    if(!ranges.length) return {status:"Unknown",tone:"muted"};
    const nowMin=now.getHours()*60+now.getMinutes(); let open=false, openIn=Infinity, closeIn=Infinity;
    for(const [a,b] of ranges){ const [ah,am]=a.split(':').map(Number), [bh,bm]=b.split(':').map(Number);
      let start=ah*60+am, end=bh*60+bm; if(end<start) end+=1440; let current=nowMin; if(nowMin<start&&end>=1440) current+=1440;
      if(current>=start&&current<=end){ open=true; closeIn=Math.min(closeIn,end-current); }
      else if(current<start){ openIn=Math.min(openIn,start-current); }
    }
    if(open){ if(closeIn<=30) return {status:"Closing soon",tone:"warn"}; return {status:"Open now",tone:"good"}; }
    if(isFinite(openIn)){ if(openIn<=30) return {status:"Opening soon",tone:"info"}; return {status:"Closed",tone:"muted"}; }
    return {status:"Closed",tone:"muted"};
  }
  function toneForHoursStatus(status=""){
    if(status==="Open now") return "good";
    if(status==="Closing soon") return "warn";
    if(status==="Opening soon") return "info";
    return "muted";
  }
  function resolveOpenStatus(venue){
    if(venue && venue.hoursStatus){
      return {status:venue.hoursStatus,tone:toneForHoursStatus(venue.hoursStatus)};
    }
    if(venue && typeof venue.openNow==="boolean"){
      return venue.openNow ? {status:"Open now",tone:"good"} : {status:"Closed",tone:"muted"};
    }
    const tags=venue?.tags||{};
    return parseOpenStatus(tags.opening_hours);
  }
  function getLocalTimeForOffset(utcOffsetMinutes){
    const now=new Date();
    if(typeof utcOffsetMinutes!=="number") return now;
    const utcMs=now.getTime()+now.getTimezoneOffset()*60000;
    return new Date(utcMs+utcOffsetMinutes*60000);
  }
  function timeStringToMinutes(value){
    if(!value||typeof value!=="string") return null;
    const hour=parseInt(value.slice(0,2),10);
    const minute=parseInt(value.slice(2),10);
    if(Number.isNaN(hour)||Number.isNaN(minute)) return null;
    return hour*60+minute;
  }
  function periodPointToMinutes(point){
    if(!point) return null;
    if(typeof point.hour==="number"&&typeof point.minute==="number") return point.hour*60+point.minute;
    if(point.time) return timeStringToMinutes(point.time);
    return null;
  }
  function getTodayHoursText(weekdayText=[],utcOffsetMinutes){
    if(!Array.isArray(weekdayText)||weekdayText.length!==7) return "";
    const localTime=getLocalTimeForOffset(utcOffsetMinutes);
    const dayIndex=localTime.getDay();
    const weekdayIndex=(dayIndex+6)%7;
    return weekdayText[weekdayIndex]||"";
  }
  function isVenueOpenNow(periods){
    if(!Array.isArray(periods)||periods.length===0) return undefined;
    const now=new Date();
    const nowMinutes=now.getDay()*1440+now.getHours()*60+now.getMinutes();
    const WEEK_MINUTES=10080;
    for(const period of periods){
      const open=period.open;
      if(!open||open.day==null) continue;
      const openTime=periodPointToMinutes(open);
      if(openTime==null) continue;
      const start=open.day*1440+openTime;
      let end=start+1440;
      if(period.close&&period.close.day!=null){
        const closeTime=periodPointToMinutes(period.close);
        if(closeTime!=null){
          end=period.close.day*1440+closeTime;
          if(end<=start) end+=WEEK_MINUTES;
        }
      }
      for(const shift of [-WEEK_MINUTES,0,WEEK_MINUTES]){
        const s=start+shift;
        const e=end+shift;
        if(nowMinutes>=s&&nowMinutes<=e) return true;
      }
    }
    return false;
  }
  function computeHoursStatus({ openingHours, utcOffsetMinutes }){
    if(!openingHours) return { status:"Hours unavailable", nextChangeText:"" };
    let isOpen;
    if(typeof openingHours.open_now==="boolean") isOpen=openingHours.open_now;
    const rawPeriods=Array.isArray(openingHours.periods)?openingHours.periods
      :Array.isArray(openingHours.regularOpeningHours?.periods)?openingHours.regularOpeningHours.periods:[];
    const periods=rawPeriods;
    if(periods.length===0){
      if(typeof isOpen==="boolean") return { status:isOpen?"Open now":"Closed", nextChangeText:"" };
      return { status:"Hours unavailable", nextChangeText:"" };
    }
    const WEEK_MINUTES=10080;
    const localTime=getLocalTimeForOffset(utcOffsetMinutes);
    const nowMinutes=localTime.getDay()*1440+localTime.getHours()*60+localTime.getMinutes();
    const intervals=[];
    let hasOpenEnded=false;
    periods.forEach(period=>{
      const open=period.open;
      if(!open||open.day==null) return;
      const openTime=periodPointToMinutes(open);
      if(openTime==null) return;
      let start=open.day*1440+openTime;
      let end=start+1440;
      if(period.close&&period.close.day!=null){
        const closeTime=periodPointToMinutes(period.close);
        if(closeTime!=null){
          end=period.close.day*1440+closeTime;
          if(end<=start) end+=WEEK_MINUTES;
        }
      } else {
        hasOpenEnded=true;
      }
      intervals.push([start,end]);
    });
    if(intervals.length===0){
      if(typeof isOpen==="boolean") return { status:isOpen?"Open now":"Closed", nextChangeText:"" };
      return { status:"Hours unavailable", nextChangeText:"" };
    }
    let openIn=Infinity;
    let closeIn=Infinity;
    let isCurrentlyOpen=false;
    intervals.forEach(([start,end])=>{
      [-WEEK_MINUTES,0,WEEK_MINUTES].forEach(shift=>{
        const s=start+shift;
        const e=end+shift;
        if(nowMinutes>=s && nowMinutes<=e){
          isCurrentlyOpen=true;
          closeIn=Math.min(closeIn,e-nowMinutes);
        } else if(nowMinutes<s){
          openIn=Math.min(openIn,s-nowMinutes);
        }
      });
    });
    const statusIsOpen=typeof isOpen==="boolean" ? isOpen : isCurrentlyOpen;
    let status="Closed";
    if(statusIsOpen){
      status=closeIn<=30 ? "Closing soon" : "Open now";
    } else if(isFinite(openIn)){
      status=openIn<=30 ? "Opening soon" : "Closed";
    } else if(typeof isOpen==="boolean"){
      status=isOpen ? "Open now" : "Closed";
    } else {
      status="Hours unavailable";
    }
    let nextChangeText="";
    if(statusIsOpen && hasOpenEnded){
      nextChangeText="Open 24 hours";
    } else if(statusIsOpen && isFinite(closeIn)){
      const closeAt=new Date(localTime.getTime()+closeIn*60000);
      nextChangeText=`Closes ${formatTime(closeAt)}`;
    } else if(!statusIsOpen && isFinite(openIn)){
      const openAt=new Date(localTime.getTime()+openIn*60000);
      nextChangeText=`Opens ${formatTime(openAt)}`;
    }
    return { status, nextChangeText };
  }

  // Google Places
  function getPrimaryCategory(types=[]){
    if(types.includes("bar")||types.includes("pub")||types.includes("night_club")) return "Pub/Bar";
    if(types.includes("cafe")) return "Cafe";
    if(types.includes("restaurant")) return "Restaurant";
    return "Other";
  }
  function getOutdoorLikely(place){
    if(!place) return false;
    const haystack=`${place.displayName||place.name||""} ${place.shortFormattedAddress||place.vicinity||""}`.toLowerCase();
    const keywords=[
      "beer garden","beer-garden","courtyard","rooftop","terrace","alfresco","outdoor seating","outdoor",
      "garden bar","beer garden pub","patio"
    ];
    return keywords.some(keyword=>haystack.includes(keyword));
  }
  function getAmenityFromTypes(types=[]){
    if(types.includes("pub")) return "pub";
    if(types.includes("bar")) return "bar";
    if(types.includes("night_club")) return "nightclub";
    if(types.includes("cafe")) return "cafe";
    if(types.includes("restaurant")) return "restaurant";
    return "";
  }
  function normalizePlace(place){
    if(!place) return null;
    // Support both new Places API (place.location) and old (place.geometry.location)
    const rawLocation=place.location||place.geometry?.location;
    if(!rawLocation) return null;
    if(place.businessStatus==="CLOSED_PERMANENTLY"||place.business_status==="CLOSED_PERMANENTLY") return null;
    if(place.permanently_closed) return null;
    const lat=typeof rawLocation.lat==="function" ? rawLocation.lat() : rawLocation.lat;
    const lng=typeof rawLocation.lng==="function" ? rawLocation.lng() : rawLocation.lng;
    if(typeof lat!=="number"||typeof lng!=="number") return null;
    const id=place.id||place.place_id;
    const name=place.displayName||place.name||"Unnamed";
    const types=place.types||[];
    const amenity=getAmenityFromTypes(types);
    const primaryCategory=place.primaryCategoryOverride||getPrimaryCategory(types);
    const photoData=resolvePlacePhotoData(place,{ width: 480, mode: "thumbnail" });
    const shortAddress=place.shortFormattedAddress||place.vicinity||"";
    const fullAddress=place.formattedAddress||place.formatted_address||"";
    const tags={
      name,
      amenity,
      types: types.join(","),
      vicinity: shortAddress,
      formatted_address: fullAddress,
      outdoor_seating: place.outdoorSeating===true ? "yes" : ""
    };
    if(isClosed(tags)) return null;
    if(lacksOutdoor(tags)) return null;
    if(isDryVenue(tags)) return null;
    const openingHours=place.regularOpeningHours||null;
    let openNow=isVenueOpenNow(openingHours?.periods||openingHours?.regularOpeningHours?.periods||[]);
    if(typeof openNow!=="boolean") openNow=place.opening_hours?.open_now;
    return {
      id,
      name,
      lat,
      lng,
      address: shortAddress||fullAddress,
      tags,
      primaryCategory,
      outdoorLikely: !!place.outdoorLikely || place.outdoorSeating===true,
      openNow,
      openingHours,
      hoursText: "",
      hasOutdoor: hasOutdoorHints(tags),
      photo: photoData,
      photos: photoData?.photos||[],
      servesBeer: place.servesBeer,
      servesWine: place.servesWine,
      servesCocktails: place.servesCocktails,
      source: "google"
    };
  }
  // Rule: VIP Lounge sub-venues are globally excluded from Sunny.
  function isGloballyExcludedVenue(venue){
    const name=String(venue?.name||"").trim().toLowerCase();
    return name.includes("vip lounge");
  }
  function normalizeAddressKey(venue){
    const address=String(
      venue?.formatted_address ||
      venue?.vicinity ||
      venue?.address ||
      venue?.tags?.formatted_address ||
      venue?.tags?.vicinity ||
      ""
    ).trim();
    if(address){
      return `addr:${address.toLowerCase().replace(/\s+/g," ")}`;
    }
    const lat=venue?.lat;
    const lng=venue?.lng;
    if(Number.isFinite(lat)&&Number.isFinite(lng)){
      return `latlng:${lat.toFixed(4)},${lng.toFixed(4)}`;
    }
    const placeId=String(venue?.id||venue?.place_id||"").trim();
    if(placeId) return `id:${placeId}`;
    const nameKey=String(venue?.name||"unknown").trim().toLowerCase();
    return `fallback:${nameKey}`;
  }
  function filterGloballyExcludedVenues(list,label="venues"){
    const venues=Array.isArray(list)?list:[];
    const filtered=venues.filter(v=>!isGloballyExcludedVenue(v));
    if((DEBUG_FILTERS||DEV_PLACES_LOGGING)&&filtered.length!==venues.length){
      console.log(`[Venues] excluded ${venues.length-filtered.length} VIP Lounge entries from ${label}.`);
    }
    return filtered;
  }
  function selectUniqueAddressVenues(list,count){
    const selected=[];
    const used=new Set();
    list.forEach((venue)=>{
      if(selected.length>=count) return;
      const key=normalizeAddressKey(venue);
      if(!key||used.has(key)) return;
      used.add(key);
      selected.push(venue);
    });
    if((DEBUG_FILTERS||DEV_PLACES_LOGGING)&&selected.length<Math.min(count,list.length)){
      console.log(`[Crawl] skipped ${Math.min(count,list.length)-selected.length} venues with duplicate addresses.`);
    }
    return selected;
  }
  function getGoogleMapsApiKey(){
    const script=[...document.querySelectorAll('script[src*="maps.googleapis.com/maps/api/js"]')].find(Boolean);
    if(!script?.src) return "";
    try{
      const url=new URL(script.src,window.location.origin);
      return url.searchParams.get("key")||"";
    } catch {
      return "";
    }
  }
  function buildLegacyPhotoEndpoint(photoReference,width=480){
    const apiKey=getGoogleMapsApiKey();
    if(!photoReference||!apiKey) return "";
    const params=new URLSearchParams({
      maxwidth: String(width),
      photo_reference: photoReference,
      key: apiKey
    });
    return `https://maps.googleapis.com/maps/api/place/photo?${params.toString()}`;
  }
  function derivePhotoUrl(photo,width=480){
    if(!photo) return "";
    if(typeof photo.getURI==="function"){
      try{ return photo.getURI({ maxWidth: width }); }catch{}
    }
    if(typeof photo.getUrl==="function"){
      try{ return photo.getUrl({ maxWidth: width }); }catch{}
    }
    if(photo.photo_reference) return buildLegacyPhotoEndpoint(photo.photo_reference,width);
    if(photo.name){
      const apiKey=getGoogleMapsApiKey();
      if(apiKey){
        return `https://places.googleapis.com/v1/${photo.name}/media?maxWidthPx=${width}&key=${apiKey}`;
      }
    }
    return "";
  }
  function normalizePlacePhotos(place,photos=[]){
    const placeId=place?.id||place?.place_id||"place";
    const list=Array.isArray(photos)?photos:[];
    return list.slice(0,10).map((photo,index)=>({
      id: photo?.name || photo?.photo_reference || `${placeId}-${index}`,
      attribution: Array.isArray(photo?.authorAttributions)
        ? photo.authorAttributions.map(a=>a.displayName||a.uri||"").filter(Boolean)
        : (Array.isArray(photo?.html_attributions) ? photo.html_attributions : []),
      caption: photo?.caption || "",
      source: photo
    }));
  }
  function getThumbnailUrl(photo,maxWidth=400){
    return derivePhotoUrl(photo?.source||photo,maxWidth);
  }
  // Every Place Photo media request is billed (Place Details Photos SKU), including repeat
  // loads of the same photo when a card re-renders. resolvePhotoSrc asks Google once per photo
  // per page for a short-lived photoUri (skipHttpRedirect=true) and reuses it for the card hero,
  // the full-screen viewer and any re-render, so each photo costs at most one billed request.
  const PHOTO_DISPLAY_WIDTH=800;
  const photoSrcCache=new Map();
  function photoSrcCacheKey(photo,width){
    const src=photo?.source||photo;
    const id=src?.name||src?.photo_reference||photo?.id||"";
    return id ? `${id}|${width}` : "";
  }
  function resolvePhotoSrc(photo,{ width=PHOTO_DISPLAY_WIDTH, placeId=null, reason="card_open" }={}){
    const key=photoSrcCacheKey(photo,width);
    if(key&&photoSrcCache.has(key)) return photoSrcCache.get(key);
    const src=photo?.source||photo;
    const pending=(async()=>{
      const apiKey=getGoogleMapsApiKey();
      if(src?.name&&apiKey&&typeof fetch==="function"){
        let billed=false;
        try{
          const res=await fetch(`https://places.googleapis.com/v1/${src.name}/media?maxWidthPx=${width}&skipHttpRedirect=true&key=${encodeURIComponent(apiKey)}`);
          billed=true;
          logPlacesApiCall({ callType:"photo", billingTier:"photo", placeId, reason, resultCount: res.ok?1:0 });
          if(res.ok){
            const json=await res.json();
            if(json?.photoUri) return json.photoUri;
          }
        } catch(e){
          if(DEV_PLACES_LOGGING) console.warn("[PlacesPhoto] photoUri lookup failed:",e);
        }
        // The lookup reached Google but returned nothing usable; don't pay twice for the same photo.
        if(billed) return "";
      }
      const url=derivePhotoUrl(src,width);
      if(url) logPlacesApiCall({ callType:"photo", billingTier:"photo", placeId, reason, resultCount:1 });
      return url;
    })();
    if(key){
      photoSrcCache.set(key,pending);
      // A failed lookup shouldn't stick for the whole page; let a later open retry.
      pending.then(url=>{ if(!url) photoSrcCache.delete(key); },()=>photoSrcCache.delete(key));
    }
    return pending;
  }
  function getLargeUrl(photo,maxWidth=1200){
    return derivePhotoUrl(photo?.source||photo,maxWidth);
  }
  function hasOutdoorFeature(place){
    if(!place) return false;
    return ["TRUE","true",true,"yes","YES"].includes(place.outdoor_seating) ||
      ["TRUE","true",true,"yes","YES"].includes(place.rooftop_seating) ||
      ["TRUE","true",true,"yes","YES"].includes(place.courtyard);
  }
  function selectPlacePhoto(place,photos=[]){
    if(!photos.length) return { selectedIndex: -1, selectedPhoto: null, photosCount: 0, strategy: "none" };
    const outdoorFeature=hasOutdoorFeature(place);
    if(!outdoorFeature){
      return { selectedIndex: 0, selectedPhoto: photos[0], photosCount: photos.length, strategy: "primary" };
    }
    // Best-effort outdoor hint support. Metadata varies by API response; currently we default
    // to first photo when no reliable outdoor metadata is present.
    const firstOutdoorIndex=photos.findIndex(photo=>{
      const attributions=(photo?.authorAttributions||photo?.html_attributions||[]).map(a=>typeof a==="string"?a:a?.displayName||"");
      const text=`${photo?.caption||""} ${attributions.join(" ")}`.toLowerCase();
      return /outdoor|terrace|rooftop|courtyard|beer ?garden|patio|alfresco/.test(text);
    });
    const selectedIndex=firstOutdoorIndex>=0 ? firstOutdoorIndex : 0;
    return { selectedIndex, selectedPhoto: photos[selectedIndex], photosCount: photos.length, strategy: firstOutdoorIndex>=0?"outdoor-hint":"outdoor-fallback-primary" };
  }
  function resolvePlacePhotoData(place,{ width=480, mode="thumbnail" }={}){
    const placeId=place?.id||place?.place_id;
    if(!placeId) return null;
    const cached=venuePhotoCache[placeId];
    if(cached&&Array.isArray(cached.photos)&&cached.photos.length){
      const selectedIndex=Number.isInteger(cached.selectedIndex)?cached.selectedIndex:0;
      const selectedPhoto=cached.photos[selectedIndex]||cached.photos[0];
      const url=mode==="detail"?getLargeUrl(selectedPhoto,width):getThumbnailUrl(selectedPhoto,width);
      if(url){
        return {
          url,
          selectedIndex,
          photosCount: cached.photos.length,
          photos: cached.photos,
          mode,
          strategy: cached.strategy||"cache"
        };
      }
    }
    const photos=normalizePlacePhotos(place,place?.photos);
    const pick=selectPlacePhoto(place,photos.map(photo=>photo.source));
    if(!photos.length||!pick.selectedPhoto) return null;
    const selectedPhoto=photos[pick.selectedIndex]||photos[0];
    const url=mode==="detail"?getLargeUrl(selectedPhoto,width):getThumbnailUrl(selectedPhoto,width);
    if(!url) return null;
    const next={
      photos,
      selectedIndex: pick.selectedIndex,
      strategy: pick.strategy,
      photosCount: photos.length
    };
    venuePhotoCache[placeId]=next;
    saveLocal(VENUE_PHOTO_CACHE_KEY,venuePhotoCache);
    if(DEV_PLACES_LOGGING){
      console.log(`[PlacesPhoto] place_id=${placeId} photos=${pick.photosCount} selectedIndex=${pick.selectedIndex} strategy=${pick.strategy}`);
    }
    return { url, selectedIndex: pick.selectedIndex, photosCount: photos.length, photos, mode, strategy: pick.strategy };
  }
  function summarizePlaceTypes(results=[]){
    const typeCounts={};
    const top=results.slice(0,20).map(place=>({
      name: place?.displayName||place?.name||"Unknown",
      primaryType: place?.primaryType||place?.types?.[0]||"unknown"
    }));
    results.forEach(place=>{
      const primary=place?.types?.[0]||"unknown";
      typeCounts[primary]=(typeCounts[primary]||0)+1;
    });
    return { typeCounts, top };
  }
  function logPlacesRequest(endpoint,params,results){
    if(!DEV_PLACES_LOGGING) return;
    const summary=summarizePlaceTypes(results);
    console.log(`[Places][${endpoint}] request`,params);
    console.log(`[Places][${endpoint}] type counts`,summary.typeCounts);
    console.log(`[Places][${endpoint}] top 20`,summary.top);
  }
  const GENERIC_PLACE_TYPES=new Set([
    "point_of_interest",
    "establishment",
    "food",
    "store",
    "premise"
  ]);
  const PUB_BAR_NAME_HINTS=[
    "hotel",
    "arms",
    "tavern",
    "inn",
    "public house",
    "pub",
    "bar",
    "brewpub",
    "taproom"
  ];
  function getPlaceTypes(place){
    const types=Array.isArray(place?.types) ? place.types : [];
    const normalized=types.map(type=>String(type).toLowerCase());
    const primaryType=place?.primaryType ? String(place.primaryType).toLowerCase() : "";
    if(primaryType && !normalized.includes(primaryType)) normalized.push(primaryType);
    return normalized;
  }
  function classifyPlace(place){
    const types=getPlaceTypes(place);
    if(types.includes("bar")) return { isPubBar:true, reason:"type:bar" };
    if(types.includes("pub")) return { isPubBar:true, reason:"type:pub" };
    const name=(place?.name||"").toLowerCase();
    const hasGenericTypes=types.length===0 || types.every(type=>GENERIC_PLACE_TYPES.has(type));
    if(name && hasGenericTypes){
      const hit=PUB_BAR_NAME_HINTS.find(hint=>name.includes(hint));
      if(hit) return { isPubBar:true, reason:`name:${hit}` };
    }
    return { isPubBar:false, reason: types.length ? `types:${types.join(",")}` : "no-types" };
  }
  function isPubBarPlace(place){
    if(place?.clubLane) return true;
    return classifyPlace(place).isPubBar;
  }
  function isCafePlace(place){
    const types=place?.types||[];
    const primary=place?.primaryType||"";
    return types.includes("cafe")||primary==="cafe"||primary==="coffee_shop";
  }
  function enforcePubFirstComposition(places,{ includeCafes=false }={}){
    if(!Array.isArray(places)||places.length===0||includeCafes) return places;
    const pubs=places.filter(isPubBarPlace);
    const others=places.filter(place=>!isPubBarPlace(place));
    if(!others.length||!pubs.length) return places;
    const maxOthers=Math.floor((pubs.length/PUB_BAR_MIN_SHARE)-pubs.length);
    if(others.length<=maxOthers) return places;
    return [...pubs,...others.slice(0,Math.max(0,maxOthers))];
  }
  // logContext.pending (an array) defers the log row so fetchPlacesForBounds can add each
  // pass's unique_new count once all passes are back; otherwise the call is logged now.
  function deferOrLogPlacesCall(logContext,row){
    const { pending, ...context }=logContext||{};
    const full={ ...context, ...row };
    if(Array.isArray(pending)) pending.push(full);
    else logPlacesApiCall(full);
  }
  // Map-search passes. Results are always returned, even if the user has moved the map on
  // since the request started: Google has already billed the call, so the caller caches the
  // result for that area instead of throwing it away. `logContext` carries the diagnostic
  // fields for places_api_calls (reason, tile_key, zoom).
  async function fetchPlacesByType({ request, types, type, keyword, searchId, passLabel, logContext={} }){
    const includedTypes=types||[type];
    const callType=keyword ? "text_search" : "nearby_search";
    let places=null;
    try{
      const { Place }=await google.maps.importLibrary("places");
      const center=request.location;
      const radius=request.radius||PLACES_QUERY_RADIUS_MAX_M;
      getPlacesSearchBudget()?.spend(1);
      if(keyword){
        const result=await Place.searchByText({
          textQuery: keyword,
          includedType: type,
          fields: PLACE_SEARCH_FIELDS,
          locationBias:{ center, radius },
          maxResultCount: 20,
          language:"en-AU"
        });
        places=result.places||[];
      } else {
        const result=await Place.searchNearby({
          fields: PLACE_SEARCH_FIELDS,
          locationRestriction:{ center, radius: PLACES_QUERY_RADIUS_MAX_M },
          includedTypes,
          rankPreference:"DISTANCE",
          maxResultCount: 20,
          language:"en-AU"
        });
        places=result.places||[];
      }
      logPlacesRequest(`searchNearby:${includedTypes.join(",")}${keyword?`+${keyword}`:""}`,{ types:includedTypes, keyword },places);
      return places;
    } catch(e){
      if(DEV_PLACES_LOGGING) console.warn(`[Places] fetchPlacesByType failed (${includedTypes.join(",")}):`,e);
      return [];
    } finally {
      deferOrLogPlacesCall(logContext,{
        callType: places ? callType : `${callType}_error`,
        billingTier:"pro",
        resultCount: places ? places.length : null,
        passLabel,
        discarded: searchId!==activeSearchId
      });
    }
  }
  async function fetchPlacesByText({ request, query, searchId, passLabel, logContext={} }){
    let places=null;
    try{
      const { Place }=await google.maps.importLibrary("places");
      const center=request.location;
      const radius=request.radius||PLACES_QUERY_RADIUS_MAX_M;
      getPlacesSearchBudget()?.spend(1);
      const result=await Place.searchByText({
        textQuery: query,
        fields: PLACE_SEARCH_FIELDS,
        locationBias:{ center, radius },
        maxResultCount: 20,
        language:"en-AU"
      });
      places=result.places||[];
      logPlacesRequest(`searchByText:${query}`,{ query },places);
      return places;
    } catch(e){
      if(DEV_PLACES_LOGGING) console.warn(`[Places] fetchPlacesByText failed (${query}):`,e);
      return [];
    } finally {
      deferOrLogPlacesCall(logContext,{
        callType: places ? "text_search" : "text_search_error",
        billingTier:"pro",
        resultCount: places ? places.length : null,
        passLabel,
        discarded: searchId!==activeSearchId
      });
    }
  }
  function calculateRadiusFromBounds(bounds){
    const center=bounds.getCenter();
    const ne=bounds.getNorthEast();
    const radiusKm=haversine(center.lat(),center.lng(),ne.lat(),ne.lng());
    const viewRadius=Math.round(radiusKm*1000);
    const radiusMeters=Math.min(PLACES_QUERY_RADIUS_MAX_M,Math.max(Math.max(PLACES_QUERY_RADIUS_MIN_M,DEFAULT_CITY_RADIUS_M),viewRadius));
    return radiusMeters;
  }
  function getIncludeCafes(){
    const flag=window.SUNNY_INCLUDE_CAFES;
    if(typeof flag==="boolean") return flag;
    try{
      const raw=localStorage.getItem("sunny_include_cafes");
      if(raw===null) return INCLUDE_CAFES_DEFAULT;
      return raw==="1"||raw==="true";
    } catch {
      return INCLUDE_CAFES_DEFAULT;
    }
  }
  // meta (optional, filled in): nearbyDistancesM — distance of each Nearby result from the
  // search centre, used to work out how much of the map this search provably covered.
  async function fetchPlacesForBounds(bounds,searchId,{ logContext={}, meta={} }={}){
    const pendingLogs=[];
    try{
      return await fetchPlacesForBoundsInner(bounds,searchId,{ logContext:{ ...logContext, pending: pendingLogs }, meta });
    } finally {
      // Log every pass, with how many venues it found that no other pass did (unique_new).
      const uniqueByPass=meta.uniqueByPass||{};
      pendingLogs.forEach(row=>{
        const uniqueNew=uniqueByPass[row.passLabel];
        logPlacesApiCall({ ...row, uniqueNew: typeof uniqueNew==="number" ? uniqueNew : null });
      });
    }
  }
  function countUniquePerPass(passes){
    const counts={};
    passes.forEach((pass,index)=>{
      const others=new Set();
      passes.forEach((other,j)=>{ if(j!==index) other.ids.forEach(id=>others.add(id)); });
      counts[pass.label]=pass.ids.filter(id=>!others.has(id)).length;
    });
    return counts;
  }
  async function fetchPlacesForBoundsInner(bounds,searchId,{ logContext, meta }){
    const center=bounds.getCenter();
    const radius=PLACES_QUERY_RADIUS_MAX_M;
    const centerLocation={lat:center.lat(),lng:center.lng()};
    const distanceRequest={ location: centerLocation };
    const textBaseRequest={ location: centerLocation, radius };
    const includeCafes=getIncludeCafes();
    const responses=[];

    // Run all independent search passes in parallel for faster loading
    const allNearbyTypes=[...PRIMARY_PUB_TYPES,...SECONDARY_PUB_TYPES];
    const nearbyCall=fetchPlacesByType({ request: distanceRequest, types: allNearbyTypes, searchId, passLabel:"nearby", logContext });

    const outdoorPasses=[
      { type: "bar", keyword: "beer garden", label: "bar+beer garden" },
      { type: "restaurant", keyword: "outdoor seating", label: "restaurant+outdoor seating" }
    ];
    if(includeCafes){
      outdoorPasses.push({ type: "cafe", keyword: "alfresco", label: "cafe+alfresco" });
    }
    const outdoorPromises=outdoorPasses.map(pass=>
      fetchPlacesByType({ request: distanceRequest, type: pass.type, keyword: pass.keyword, searchId, passLabel: pass.label, logContext }).then(results=>{
        if(DEBUG_PLACES) console.log(`[Places] ${pass.label} results: ${results.length}`);
        return { results, outdoor: true, label: pass.label };
      })
    );

    const clubQueries=["sports club"];
    const clubNameHints=["bowling club","bowls club","bowlo","sports club","workers club","rsl","leagues"];
    const clubSanityCheck=(place)=>{
      const name=(place?.displayName||place?.name||"").toLowerCase();
      return clubNameHints.some(hint=>name.includes(hint));
    };
    const clubExclusions=[];
    const logClubExclusion=(place,reason)=>{
      if(!DEBUG_PLACES) return;
      clubExclusions.push({ name: place?.displayName||place?.name||"Unknown", reason });
    };
    const clubLaneCounts=[];
    const clubPromises=clubQueries.map(query=>
      fetchPlacesByText({ request: textBaseRequest, query, searchId, passLabel:`club+${query}`, logContext }).then(results=>{
        const saneResults=results.filter(place=>{
          const keep=clubSanityCheck(place);
          if(!keep) logClubExclusion(place,"excluded: club sanity");
          return keep;
        });
        if(DEBUG_PLACES){
          clubLaneCounts.push({ query, total: results.length, sane: saneResults.length });
        }
        return { results: saneResults, outdoor: true, label: `club+${query}`, clubLane: true };
      })
    );

    // Await all parallel searches at once
    const [nearbyPlaces,...keywordResults]=await Promise.all([
      nearbyCall,
      ...outdoorPromises,
      ...clubPromises
    ]);
    meta.nearbyDistancesM=nearbyPlaces.map(place=>{
      const loc=place?.location;
      const lat=typeof loc?.lat==="function" ? loc.lat() : loc?.lat;
      const lng=typeof loc?.lng==="function" ? loc.lng() : loc?.lng;
      return (typeof lat==="number"&&typeof lng==="number") ? haversine(centerLocation.lat,centerLocation.lng,lat,lng)*1000 : null;
    }).filter(d=>typeof d==="number");

    // Split the single nearby response into primary and secondary passes
    const primaryPlaces=nearbyPlaces.filter(p=>(p.types||[]).some(t=>PRIMARY_PUB_TYPES.includes(t)));
    const secondaryPlaces=nearbyPlaces.filter(p=>!primaryPlaces.includes(p));
    if(DEBUG_PLACES){
      console.log(`[Places] nearby primary (${PRIMARY_PUB_TYPES.join(",")}) results: ${primaryPlaces.length}`);
      console.log(`[Places] nearby secondary (${SECONDARY_PUB_TYPES.join(",")}) results: ${secondaryPlaces.length}`);
    }
    responses.push(
      { results: primaryPlaces, outdoor: false, label: allNearbyTypes.join(","), pass: "primary" },
      { results: secondaryPlaces, outdoor: false, label: "secondary-pub", pass: "secondary-pub" }
    );
    responses.push(...keywordResults);

    const primaryCount=responses
      .filter(entry=>entry.pass==="primary")
      .reduce((sum,entry)=>sum+entry.results.length,0);
    if(primaryCount<MIN_PRIMARY_RESULTS){
      const expansionRadius=Math.min(PLACES_QUERY_RADIUS_MAX_M,radius+RADIUS_EXPANSION_STEP_M);
      const expansionRequest={ ...textBaseRequest, radius: expansionRadius };
      const fallbackResults=await Promise.all([
        fetchPlacesByText({ request: expansionRequest, query: "pub", searchId, passLabel:"fallback-text-pub", logContext }).then(results=>{
          if(DEBUG_PLACES) console.log(`[Places] fallback pub results: ${results.length}`);
          return { results, outdoor: false, label: "fallback-text-pub" };
        })
      ]);
      responses.push(...fallbackResults);
    }
    const idsOf=list=>(list||[]).map(place=>place?.id||place?.place_id).filter(Boolean);
    meta.uniqueByPass=countUniquePerPass([
      { label:"nearby", ids: idsOf(nearbyPlaces) },
      ...responses.filter(entry=>entry.pass!=="primary"&&entry.pass!=="secondary-pub").map(entry=>({ label: entry.label, ids: idsOf(entry.results) }))
    ]);
    if(DEBUG_PLACES){
      clubLaneCounts.forEach(entry=>{
        console.log(`[Clubs] ${entry.query} results: ${entry.total} (after sanity ${entry.sane})`);
      });
    }
    const merged=[];
    const seen=new Set();
    const mergedById=new Map();
    const totalCount=responses.reduce((sum,entry)=>sum+entry.results.length,0);
    responses.forEach(entry=>{
      entry.results.forEach(place=>{
        const pid=place?.id||place?.place_id;
        if(place&&pid&&!seen.has(pid)){
          seen.add(pid);
          place._discoverySource=entry.label||"";
          if(entry.outdoor) place.outdoorLikely=true;
          if(entry.clubLane){
            place.clubLane=true;
            place.primaryCategoryOverride="Club";
          }
          merged.push(place);
          mergedById.set(pid,place);
        } else if(place&&pid&&entry.outdoor){
          const existing=mergedById.get(pid);
          if(existing) existing.outdoorLikely=true;
          if(existing&&entry.clubLane){
            existing.clubLane=true;
            existing.primaryCategoryOverride="Club";
          }
        }
      });
    });
    if(DEBUG_PLACES) console.log(`[Places] merged ${totalCount} results, deduped ${merged.length}`);
    merged.forEach(place=>{
      const pid=place?.id||place?.place_id;
      if(!pid) return;
      const result=scoreVenueCandidate(place,place._discoverySource||"");
      venueScoreCache.set(pid,{ ...result, discoverySource:place._discoverySource||"" });
    });
    const allowTypes=[...VENUE_ALLOW_TYPES,...(includeCafes?["cafe"]:[])];
    const excludeTypes=VENUE_EXCLUDE_TYPES;
    const nameExclusions=VENUE_NAME_EXCLUSIONS;
    const excludedSamples=[];
    const logExclusion=(place,reason)=>{
      if(!DEBUG_FILTERS||excludedSamples.length>=5) return;
      excludedSamples.push({ name: place?.displayName||place?.name||"Unknown", reason });
    };
    const beforeCount=merged.length;
    const allowFiltered=merged.filter(place=>{
      const types=place?.types||[];
      const keep=place?.clubLane ? true : types.some(type=>allowTypes.includes(type));
      if(!keep) logExclusion(place,"excluded: not hospitality");
      return keep;
    });
    const excludeFiltered=allowFiltered.filter(place=>{
      const types=place?.types||[];
      const hit=types.find(type=>excludeTypes.includes(type));
      if(!hit) return true;
      // Pub hotels: "lodging" is ancillary when the venue is also a pub/bar
      if(hit==="lodging"&&(types.includes("pub")||types.includes("bar")||types.includes("night_club"))) return true;
      logExclusion(place,`excluded: ${hit}`);
      if(place?.clubLane) logClubExclusion(place,`excluded: ${hit}`);
      return false;
    });
    const primaryTypeFiltered=excludeFiltered.filter(place=>{
      const primary=place?.primaryType||"";
      if(!primary||place?.clubLane||!EXCLUDED_PRIMARY_TYPES.has(primary)) return true;
      const types=getPlaceTypes(place);
      const isPubOrBar=types.includes("bar")||types.includes("pub")||types.includes("night_club");
      if(isPubOrBar) return true;
      const servesAlcohol=place.servesBeer===true||place.servesWine===true||place.servesCocktails===true;
      if(servesAlcohol) return true;
      logExclusion(place,`excluded: primaryType ${primary} (no alcohol confirmed)`);
      return false;
    });
    const alcoholFiltered=primaryTypeFiltered.filter(place=>{
      if(place?.clubLane) return true;
      const types=getPlaceTypes(place);
      const isPubOrBar=types.includes("bar")||types.includes("pub")||types.includes("night_club");
      if(isPubOrBar) return true;
      if(isConfirmedDryByPlacesApi(place)){
        logExclusion(place,"excluded: confirmed no alcohol (servesBeer/Wine/Cocktails all false)");
        return false;
      }
      return true;
    });
    const nameFiltered=alcoholFiltered.filter(place=>{
      const name=(place?.displayName||place?.name||"").toLowerCase();
      const hit=nameExclusions.find(term=>name.includes(term));
      if(hit){
        logExclusion(place,`excluded: name ${hit}`);
        if(place?.clubLane) logClubExclusion(place,`excluded: name ${hit}`);
        return false;
      }
      return true;
    });
    const cafeFiltered=nameFiltered.filter(place=>includeCafes || !isCafePlace(place) || isPubBarPlace(place));
    const outdoorFiltered=cafeFiltered.filter(place=>{
      const outdoorLikely=!!place.outdoorLikely||getOutdoorLikely(place)||place.outdoorSeating===true;
      place.outdoorLikely=outdoorLikely;
      if(OUTDOOR_ONLY && !outdoorLikely){
        logExclusion(place,"excluded: no outdoor signal");
        if(place?.clubLane) logClubExclusion(place,"excluded: no outdoor signal");
      }
      return OUTDOOR_ONLY ? outdoorLikely : true;
    });
    if(DEBUG_PLACES){
      const clubDisplayedCount=outdoorFiltered.filter(place=>place?.clubLane).length;
      console.log(`[Clubs] final displayed: ${clubDisplayedCount}`);
      if(clubExclusions.length){
        console.log("[Clubs] excluded items:",clubExclusions);
      }
    }
    if(DEBUG_FILTERS){
      console.log(`[Filters] before ${beforeCount}`);
      console.log(`[Filters] after allowlist ${allowFiltered.length}`);
      console.log(`[Filters] after exclude types ${excludeFiltered.length}`);
      console.log(`[Filters] after name excludes ${nameFiltered.length}`);
      console.log(`[Filters] after cafe filter ${cafeFiltered.length}`);
      console.log(`[Filters] after outdoor required ${outdoorFiltered.length}`);
      if(excludedSamples.length){
        console.log("[Filters] sample exclusions:",excludedSamples);
      }
    }
    const compositionAdjusted=enforcePubFirstComposition(outdoorFiltered,{ includeCafes });
    const finalPlaces=compositionAdjusted.slice(0,Math.max(MIN_TOTAL_RESULTS,compositionAdjusted.length));
    if(DEBUG_FILTERS||DEV_PLACES_LOGGING){
      const pubCount=finalPlaces.filter(isPubBarPlace).length;
      console.log(`[Places] final composition pubs/bars ${pubCount}/${finalPlaces.length}`);
    }
    return finalPlaces;
  }

  async function fetchPlacesByTypeForCrawl({ request, type, keyword, requestId }){
    if(requestId!==crawlBuildRequestId) return [];
    try{
      const { Place }=await google.maps.importLibrary("places");
      const center=request.location;
      let places;
      if(keyword){
        const result=await Place.searchByText({
          textQuery: keyword,
          includedType: type,
          fields: PLACE_SEARCH_FIELDS,
          locationBias:{ center, radius: PLACES_QUERY_RADIUS_MAX_M },
          maxResultCount: 20,
          language:"en-AU"
        });
        places=result.places||[];
        logPlacesApiCall({ callType:"text_search", billingTier:"pro", resultCount:places.length, reason:"crawl" });
      } else {
        const result=await Place.searchNearby({
          fields: PLACE_SEARCH_FIELDS,
          locationRestriction:{ center, radius: PLACES_QUERY_RADIUS_MAX_M },
          includedTypes:[type],
          rankPreference:"DISTANCE",
          maxResultCount: 20,
          language:"en-AU"
        });
        places=result.places||[];
        logPlacesApiCall({ callType:"nearby_search", billingTier:"pro", resultCount:places.length, reason:"crawl" });
      }
      if(requestId!==crawlBuildRequestId) return [];
      return places;
    } catch(e){
      if(DEV_CRAWL_LOGGING) console.warn(`[Crawl] fetchPlacesByTypeForCrawl failed (${type}):`,e);
      return [];
    }
  }

  async function fetchPlacesByTextForCrawl({ request, query, requestId }){
    if(requestId!==crawlBuildRequestId) return [];
    try{
      const { Place }=await google.maps.importLibrary("places");
      const center=request.location;
      const radius=request.radius||PLACES_QUERY_RADIUS_MAX_M;
      const { places=[] }=await Place.searchByText({
        textQuery: query,
        fields: PLACE_SEARCH_FIELDS,
        locationBias:{ center, radius },
        maxResultCount: 20,
        language:"en-AU"
      });
      logPlacesApiCall({ callType:"text_search", billingTier:"pro", resultCount:places.length, reason:"crawl" });
      if(requestId!==crawlBuildRequestId) return [];
      return places;
    } catch(e){
      if(DEV_CRAWL_LOGGING) console.warn(`[Crawl] fetchPlacesByTextForCrawl failed (${query}):`,e);
      return [];
    }
  }

  async function fetchPlacesForCrawlCenter(center,requestId,radiusMeters){
    const radius=Math.min(
      PLACES_QUERY_RADIUS_MAX_M,
      Math.max(PLACES_QUERY_RADIUS_MIN_M,DEFAULT_CITY_RADIUS_M,Number(radiusMeters)||0)
    );
    const centerLocation={ lat: center.lat, lng: center.lng };
    const distanceRequest={ location: centerLocation };
    const textBaseRequest={ location: centerLocation, radius };
    const includeCafes=getIncludeCafes();
    const responses=[];
    for(const type of PRIMARY_PUB_TYPES){
      if(requestId!==crawlBuildRequestId) return [];
      const results=await fetchPlacesByTypeForCrawl({ request: distanceRequest, type, requestId });
      responses.push({ results, outdoor: false, label: type, pass: "primary" });
    }
    for(const type of SECONDARY_PUB_TYPES){
      if(requestId!==crawlBuildRequestId) return [];
      const results=await fetchPlacesByTypeForCrawl({ request: distanceRequest, type, requestId });
      responses.push({ results, outdoor: false, label: type, pass: "secondary-pub" });
    }
    const outdoorPasses=[
      { type: "bar", keyword: "beer garden", label: "bar+beer garden" },
      { type: "restaurant", keyword: "outdoor seating", label: "restaurant+outdoor seating" }
    ];
    if(includeCafes){
      outdoorPasses.push({ type: "cafe", keyword: "alfresco", label: "cafe+alfresco" });
    }
    for(const pass of outdoorPasses){
      if(requestId!==crawlBuildRequestId) return [];
      const results=await fetchPlacesByTypeForCrawl({ request: distanceRequest, type: pass.type, keyword: pass.keyword, requestId });
      responses.push({ results, outdoor: true, label: pass.label });
    }
    const clubQueries=["sports club"];
    const clubNameHints=["bowling club","bowls club","bowlo","sports club","workers club","rsl","leagues"];
    const clubSanityCheck=(place)=>{
      const name=(place?.displayName||place?.name||"").toLowerCase();
      return clubNameHints.some(hint=>name.includes(hint));
    };
    for(const query of clubQueries){
      if(requestId!==crawlBuildRequestId) return [];
      const results=await fetchPlacesByTextForCrawl({ request: textBaseRequest, query, requestId });
      const saneResults=results.filter(place=>clubSanityCheck(place));
      responses.push({ results: saneResults, outdoor: true, label: `club+${query}`, clubLane: true });
    }
    const primaryCount=responses
      .filter(entry=>entry.pass==="primary")
      .reduce((sum,entry)=>sum+entry.results.length,0);
    if(primaryCount<MIN_PRIMARY_RESULTS){
      if(requestId!==crawlBuildRequestId) return [];
      const expansionRadius=Math.min(PLACES_QUERY_RADIUS_MAX_M,radius+RADIUS_EXPANSION_STEP_M);
      const expansionRequest={ ...textBaseRequest, radius: expansionRadius };
      const fallbackResults=await fetchPlacesByTextForCrawl({ request: expansionRequest, query: "pub", requestId });
      responses.push({ results: fallbackResults, outdoor: false, label: "fallback-text-pub" });
    }
    const merged=[];
    const seen=new Set();
    const mergedById=new Map();
    responses.forEach(entry=>{
      entry.results.forEach(place=>{
        const pid=place?.id||place?.place_id;
        if(place&&pid&&!seen.has(pid)){
          seen.add(pid);
          if(entry.outdoor) place.outdoorLikely=true;
          if(entry.clubLane){
            place.clubLane=true;
            place.primaryCategoryOverride="Club";
          }
          merged.push(place);
          mergedById.set(pid,place);
        } else if(place&&pid&&entry.outdoor){
          const existing=mergedById.get(pid);
          if(existing) existing.outdoorLikely=true;
          if(existing&&entry.clubLane){
            existing.clubLane=true;
            existing.primaryCategoryOverride="Club";
          }
        }
      });
    });
    const allowTypes=["bar","pub","restaurant","night_club","wine_bar","sports_bar","cocktail_bar","brewery",...(includeCafes?["cafe"]:[])];
    const excludeTypes=[
      "fast_food_restaurant",
      "convenience_store","gas_station","supermarket","grocery_or_supermarket",
      "pharmacy","drugstore","department_store","shopping_mall",
      "meal_delivery","meal_takeaway",
      "bakery","liquor_store","store","car_wash","laundry",
      "lodging","car_rental","travel_agency","insurance_agency",
      "real_estate_agency","moving_company"
    ];
    const nameExclusions=[
      "zambrero","mcdonald","kfc","subway","domino","pizza hut","hungry jack","guzman","gyg","taco bell",
      "7-eleven","7 eleven","bp","shell","ampol","caltex","mobil","service station","petrol","servo",
      "red rooster","oporto","nando","chicken treat","el jannah",
      "boost juice","chatime","gong cha","bubble tea",
      "grill'd","betty's burgers","five guys","carl's jr","wendy's","burger king","in-n-out",
      "sushi hub","sushi sushi","roll'd","mad mex","salsa's",
      "donut king","krispy kreme","baskin","cold rock","gelato messina",
      "starbucks","gloria jean","jamaica blue",
      "bakers delight","brumby","pie face","ferguson plarre",
      "kebab","charcoal chicken","fish & chip","fish and chip","fish n chip",
      "pizza capers","crust pizza","la porchetta","eagle boys",
      "oliver's real food","sumo salad","soul origin"
    ];
    const allowFiltered=merged.filter(place=>{
      const types=place?.types||[];
      return place?.clubLane ? true : types.some(type=>allowTypes.includes(type));
    });
    const excludeFiltered=allowFiltered.filter(place=>{
      const types=place?.types||[];
      const hit=types.find(type=>excludeTypes.includes(type));
      if(!hit) return true;
      // Pub hotels: "lodging" is ancillary when the venue is also a pub/bar
      if(hit==="lodging"&&(types.includes("pub")||types.includes("bar")||types.includes("night_club"))) return true;
      return false;
    });
    const primaryTypeFiltered=excludeFiltered.filter(place=>{
      const primary=place?.primaryType||"";
      if(!primary||place?.clubLane||!EXCLUDED_PRIMARY_TYPES.has(primary)) return true;
      const types=getPlaceTypes(place);
      const isPubOrBar=types.includes("bar")||types.includes("pub")||types.includes("night_club");
      if(isPubOrBar) return true;
      return place.servesBeer===true||place.servesWine===true||place.servesCocktails===true;
    });
    const alcoholFiltered=primaryTypeFiltered.filter(place=>{
      if(place?.clubLane) return true;
      const types=getPlaceTypes(place);
      const isPubOrBar=types.includes("bar")||types.includes("pub")||types.includes("night_club");
      if(isPubOrBar) return true;
      return !isConfirmedDryByPlacesApi(place);
    });
    const nameFiltered=alcoholFiltered.filter(place=>{
      const name=(place?.displayName||place?.name||"").toLowerCase();
      const hit=nameExclusions.find(term=>name.includes(term));
      return !hit;
    });
    const cafeFiltered=nameFiltered.filter(place=>includeCafes || !isCafePlace(place) || isPubBarPlace(place));
    const crawlEligible=cafeFiltered.map(place=>{
      const outdoorLikely=!!place.outdoorLikely||getOutdoorLikely(place);
      place.outdoorLikely=outdoorLikely;
      return place;
    });
    const outdoorFiltered=shouldIncludeNoOutdoorVenues() ? crawlEligible : crawlEligible.filter(place=>place.outdoorLikely);
    const compositionAdjusted=enforcePubFirstComposition(outdoorFiltered,{ includeCafes });
    const finalPlaces=compositionAdjusted.slice(0,Math.max(MIN_TOTAL_RESULTS,compositionAdjusted.length));
    if(DEBUG_FILTERS||DEV_PLACES_LOGGING){
      const pubCount=finalPlaces.filter(isPubBarPlace).length;
      console.log(`[Places] final crawl composition pubs/bars ${pubCount}/${finalPlaces.length}`);
    }
    return finalPlaces;
  }

  async function fetchCrawlVenuesForCenter(center,requestId,radiusMeters){
    if(requestId!==crawlBuildRequestId) return [];
    const cacheKey=getCrawlVenueCacheKey(center,radiusMeters);
    const cachedEntry=cacheKey ? getCrawlVenueCacheEntry(cacheKey) : null;
    if(cachedEntry && Date.now()-cachedEntry.ts<=VIEWPORT_CACHE_TTL_MS){
      return filterGloballyExcludedVenues(cachedEntry.data,"crawl-cache");
    }
    const places=await fetchPlacesForCrawlCenter(center,requestId,radiusMeters);
    if(requestId!==crawlBuildRequestId) return [];
    const normalized=places.map(normalizePlace).filter(Boolean);
    const filtered=filterGloballyExcludedVenues(normalized,"crawl-fetch");
    if(cacheKey) setCrawlVenueCacheEntry(cacheKey,filtered);
    if(filtered.length){
      mergeVenues(filtered);
    }
    return filtered;
  }
  function serializePeriodsForCache(periods){
    if(!Array.isArray(periods)) return [];
    const normalizePoint=(point)=>{
      if(!point||point.day==null) return null;
      if(typeof point.hour==="number") return { day:point.day, hour:point.hour, minute:point.minute??0 };
      if(point.time){
        const h=parseInt(point.time.slice(0,2),10);
        const m=parseInt(point.time.slice(2),10);
        if(!Number.isNaN(h)&&!Number.isNaN(m)) return { day:point.day, hour:h, minute:m };
      }
      return null;
    };
    return periods.map(p=>({
      open: normalizePoint(p.open),
      close: p.close ? normalizePoint(p.close) : null
    })).filter(p=>p.open);
  }
  function serializePhotosForCache(photos){
    return (photos||[]).map(p=>{
      const src=p.source||p;
      return { id:p.id||null, attribution:p.attribution||[], caption:p.caption||"", name:src?.name||null, photo_reference:src?.photo_reference||null };
    }).filter(p=>p.name||p.photo_reference);
  }
  function deserializePhotosFromCache(stored){
    return (stored||[]).map(p=>({
      id: p.id,
      attribution: p.attribution||[],
      caption: p.caption||"",
      source: { name:p.name||null, photo_reference:p.photo_reference||null, html_attributions:p.attribution||[] }
    }));
  }
  async function getCachedVenueDetails(placeId){
    const sb=getVenueDetailsSupabase();
    if(!sb) return null;
    try{
      const { data, error }=await sb.from("venue_details").select("*").eq("place_id",placeId).maybeSingle();
      if(error||!data) return null;
      if(Date.now()-new Date(data.fetched_at).getTime()>VENUE_DETAILS_CACHE_TTL_MS) return null;
      // The Supabase query builder is thenable but has no .catch(); calling .catch() threw here,
      // which made every cache lookup return null and fall through to a paid Places call.
      sb.rpc("increment_venue_view_count",{p_place_id:placeId}).then(()=>{},()=>{});
      return data;
    } catch(e){ return null; }
  }
  async function saveVenueDetailsToSupabase(placeId, details){
    const sb=getVenueDetailsSupabase();
    if(!sb) return;
    try{
      await sb.from("venue_details").upsert({
        place_id: placeId,
        name: details.name,
        weekday_hours: details.weekday_hours,
        periods: details.periods,
        utc_offset_minutes: details.utc_offset_minutes,
        photos: details.photos,
        fetched_at: new Date().toISOString()
      },{ onConflict:"place_id" });
    } catch(e){ /* non-fatal */ }
  }
  function applyVenueDetailsFromCache(venue, cached){
    const existing=allVenues[venue.id];
    if(existing) existing.detailsFetching=false;
    venue.detailsFetching=false;
    const utcOffsetMinutes=cached.utc_offset_minutes;
    const weekdayHours=cached.weekday_hours||[];
    const fakeOpeningHours={ periods:cached.periods||[], open_now:venue.openNow };
    const { status:hoursStatus, nextChangeText }=computeHoursStatus({ openingHours:fakeOpeningHours, utcOffsetMinutes });
    const hoursText=getTodayHoursText(weekdayHours,utcOffsetMinutes)||"";
    const photos=deserializePhotosFromCache(cached.photos);
    let detailPhoto=null;
    if(photos.length){
      const pick=selectPlacePhoto({ place_id:venue.id },photos.map(p=>p.source));
      if(pick.selectedIndex>=0){
        const next={ photos, selectedIndex:pick.selectedIndex, strategy:pick.strategy, photosCount:photos.length };
        venuePhotoCache[venue.id]=next;
        saveLocal(VENUE_PHOTO_CACHE_KEY,venuePhotoCache);
        const url=getLargeUrl(photos[pick.selectedIndex],1200);
        if(url) detailPhoto={ url, selectedIndex:pick.selectedIndex, photosCount:photos.length, photos, mode:"detail", strategy:pick.strategy };
      }
    }
    const updated={
      ...venue,
      hoursStatus,
      nextChangeText,
      hoursText,
      weekdayHours,
      utcOffsetMinutes,
      photo: detailPhoto||venue.photo,
      photos: detailPhoto?.photos||venue.photos||[]
    };
    if(allVenues[venue.id]) allVenues[venue.id]={...allVenues[venue.id],...updated, detailsFetched:true };
    venue.detailsFetched=true;
    if(openVenueId===venue.id&&allVenues[venue.id]) showVenueCard(allVenues[venue.id]);
  }
  async function fetchVenueDetails(venue){
    if(!venue||!venue.id) return;
    const existing=allVenues[venue.id];
    if(existing?.detailsFetched||existing?.detailsFetching||venue.detailsFetched||venue.detailsFetching) return;
    if(existing) existing.detailsFetching=true;
    venue.detailsFetching=true;
    try{
      const cached=await getCachedVenueDetails(venue.id);
      if(cached){ applyVenueDetailsFromCache(venue,cached); return; }
    } catch(e){ /* fall through to Google */ }
    const detailsBudget=getPlacesDetailsBudget();
    if(detailsBudget&&!detailsBudget.canSpend(1)){
      // Over the per-browser cap: show the card without hours/photos rather than pay again.
      if(existing) existing.detailsFetching=false;
      venue.detailsFetching=false;
      return;
    }
    try{
      const { Place }=await google.maps.importLibrary("places");
      const place=new Place({ id: venue.id });
      detailsBudget?.spend(1);
      await place.fetchFields({ fields:[...PLACE_DETAIL_FIELDS,"utcOffsetMinutes"] });
      logPlacesApiCall({ callType:"place_details", billingTier:"enterprise", placeId:venue.id, reason:"card_open" });
      if(existing) existing.detailsFetching=false;
      venue.detailsFetching=false;
      // Prefer hours from the freshly-fetched Place object (regularOpeningHours is now
      // in PLACE_DETAIL_FIELDS and no longer returned by search calls).
      const openingHours=place.regularOpeningHours||venue.openingHours||existing?.openingHours||null;
      const utcOffsetMinutes=typeof place.utcOffsetMinutes==="number" ? place.utcOffsetMinutes : null;
      const { status:hoursStatus, nextChangeText }=computeHoursStatus({ openingHours, utcOffsetMinutes });
      const weekdayHours=openingHours?.weekdayDescriptions||[];
      const hoursText=getTodayHoursText(weekdayHours,utcOffsetMinutes)||"";
      const detailPhoto=resolvePlacePhotoData(place,{ width: 1200, mode: "detail" });
      let openNow=isVenueOpenNow(openingHours?.periods||[]);
      if(typeof openNow!=="boolean") openNow=venue.openNow;
      const updated={
        ...venue,
        openNow,
        hoursStatus,
        nextChangeText,
        hoursText,
        weekdayHours,
        utcOffsetMinutes,
        photo: detailPhoto||venue.photo,
        photos: detailPhoto?.photos||venue.photos||[]
      };
      if(allVenues[venue.id]) allVenues[venue.id]={...allVenues[venue.id],...updated, detailsFetched:true };
      venue.detailsFetched=true;
      if(openVenueId===venue.id&&allVenues[venue.id]) showVenueCard(allVenues[venue.id]);
      const normalized=normalizePlacePhotos(place,place.photos||[]);
      saveVenueDetailsToSupabase(venue.id,{
        name: place.displayName||venue.name||null,
        weekday_hours: weekdayHours,
        periods: serializePeriodsForCache(openingHours?.periods||[]),
        utc_offset_minutes: utcOffsetMinutes,
        photos: serializePhotosForCache(normalized)
      });
    } catch(e){
      if(existing) existing.detailsFetching=false;
      venue.detailsFetching=false;
      if(DEV_PLACES_LOGGING) console.warn("[Places] fetchVenueDetails failed:",e);
    }
  }
  function hasOutdoorHints(tags={}){
    const t=x=>(x||"").toLowerCase();
    const name=t(tags.name);
    const desc=t(tags.description||tags.note||"");
    const outdoorExplicit=["yes","limited","seasonal"].includes(t(tags.outdoor_seating))||
      t(tags.terrace)==="yes"||t(tags.roof_terrace)==="yes"||t(tags.garden)==="yes"||
      t(tags.patio)==="yes"||t(tags.deck)==="yes"||t(tags.outdoor)==="yes";
    const nameHints=/beer ?garden|courtyard|terrace|rooftop|roof ?top|outdoor|al ?fresco|alfresco/.test(name);
    const textHints=/courtyard|terrace|rooftop|beer ?garden|patio|alfresco|sun deck/.test(desc);
    const seatHints=t(tags["seating:outdoor"])==="yes"||t(tags["seating:covered"])==="yes"||t(tags["seating:terrace"])==="yes";
    return !!(outdoorExplicit||nameHints||textHints||seatHints);
  }
  function lacksOutdoor(tags={}){
    const amenity=(tags.amenity||"").toLowerCase();
    if(!shouldRequireOutdoor(amenity)) return false;
    const t=x=>(x||"").toLowerCase();
    const flag=t(tags.outdoor_seating);
    if(flag==="no"||flag==="none") return true;
    if(t(tags["seating:outdoor"])==="no") return true;
    if(/indoor only|inside only|no outdoor/i.test(tags.description||"")) return true;
    return false;
  }
  function isConfirmedDryByPlacesApi(place){
    const { servesBeer, servesWine, servesCocktails }=place||{};
    const hasData=[servesBeer,servesWine,servesCocktails].some(v=>typeof v==="boolean");
    if(!hasData) return false;
    return servesBeer===false && servesWine===false && servesCocktails===false;
  }

  // ── Venue qualification enrichment flow ──────────────────────────────────────

  function scoreVenueCandidate(place, discoverySource){
    const types=place?.types||[];
    const primaryType=place?.primaryType||"";
    const name=(place?.displayName||place?.name||"").toLowerCase();
    if(place?.businessStatus&&place.businessStatus!=="OPERATIONAL"){
      return { score:-100, bucket:"excluded", reasons:["not operational"] };
    }
    let score=0;
    if(types.includes("bar")||primaryType==="bar") score+=50;
    if(types.includes("pub")||primaryType==="pub") score+=50;
    if(types.includes("restaurant")||primaryType==="restaurant") score+=30;
    if(types.includes("cafe")||primaryType==="cafe") score+=15;
    if(types.includes("night_club")||primaryType==="night_club") score+=25;
    if(types.includes("hotel")||primaryType==="hotel") score+=15;
    if(name.includes("beer garden")) score+=60;
    if(name.includes("rooftop")) score+=40;
    if(name.includes("terrace")) score+=35;
    if(name.includes("garden")) score+=25;
    if(name.includes("pub")) score+=40;
    if(name.includes("bar")) score+=35;
    if(name.includes("brewery")) score+=40;
    const src=discoverySource||"";
    if(src.includes("beer garden")) score+=50;
    else if(src.includes("outdoor seating")) score+=40;
    else if(src.includes("outdoor dining")) score+=35;
    else if(src.includes("rooftop bar")) score+=45;
    else if(src.includes("terrace bar")) score+=45;
    const badTypes=["school","hospital","doctor","dentist","gym","bank","supermarket","store","shopping_mall","church","pharmacy","real_estate_agency"];
    if(badTypes.some(t=>types.includes(t)||primaryType===t)) score-=100;
    const badNames=["clinic","dental","dentist","school","college","office","gym","pharmacy","supermarket"];
    if(badNames.some(t=>name.includes(t))) score-=60;
    let bucket="low_confidence";
    if(score>=80) bucket="obvious_fit";
    else if(score>=45) bucket="medium_confidence";
    else if(score>=20) bucket="weak_candidate";
    else bucket="excluded";
    return { score, bucket };
  }

  // Shared with the tests: js/qualification-core.js. A "rejected_" row is locked
  // there — never refreshed from Places and never overwritten by the client.
  const Qualification=window.SunnyQualification;
  function qualifyVenueFromEnrichment(place){
    return Qualification.qualifyFromPlace(place);
  }

  // Writes to the `events` table (enrichment quality audit — scores, buckets, outcomes,
  // cache hits). Billing audit (which API tier was billed) goes to `places_api_calls`
  // via logPlacesApiCall, which is called separately in enrichPlaceQualification.
  function logEnrichmentEvent(data){
    try{
      const sb=getVenueDetailsSupabase();
      if(!sb) return;
      const sessionId=sessionStorage.getItem("sunny_session_id");
      if(DEV_PLACES_LOGGING) console.log("[Enrichment]",data);
      if(!sessionId) return;
      sb.from("events").insert({
        session_id: sessionId,
        place_id: data.placeId||null,
        event_type: "enrichment",
        metadata: {
          display_name: data.displayName||"",
          discovery_source: data.discoverySource||"",
          candidate_score: data.candidateScore??null,
          candidate_bucket: data.candidateBucket||"",
          was_enriched: !!data.wasEnriched,
          enrichment_reason: data.enrichmentReason||"",
          enrichment_type: data.enrichmentType||"",
          qualification_status: data.qualificationStatus||"",
          api_call_type: data.apiCallType||"",
          field_mask_used: data.fieldMaskUsed||"",
          cache_hit: !!data.cacheHit,
          cache_miss: !!data.cacheMiss
        }
      }).then(()=>{}).catch(()=>{});
    } catch{ /* no-op */ }
  }

  async function saveVenueQualificationToSupabase(placeId, fields){
    const sb=getVenueDetailsSupabase();
    if(!sb) return;
    try{
      await sb.from("venue_details").upsert(
        { place_id: placeId, ...fields },
        { onConflict:"place_id" }
      );
    } catch{ /* non-fatal */ }
  }

  let qualificationEnricher=null;
  function getQualificationEnricher(){
    if(qualificationEnricher) return qualificationEnricher;
    qualificationEnricher=Qualification.createQualificationEnricher({
      ttlMs: QUALIFICATION_CACHE_TTL_MS,
      async readRow(placeId){
        const sb=getVenueDetailsSupabase();
        if(!sb) return null;
        const { data, error }=await sb.from("venue_details")
          .select("qualification_status,last_enriched_at,enrichment_source,outdoor_seating,serves_beer,serves_wine,serves_cocktails")
          .eq("place_id",placeId)
          .maybeSingle();
        return error ? null : (data||null);
      },
      async fetchPlace(placeId){
        const { Place }=await google.maps.importLibrary("places");
        const place=new Place({ id: placeId });
        await place.fetchFields({ fields: PLACE_QUALIFICATION_FIELDS });
        logPlacesApiCall({ callType:"place_details", billingTier:"enterprise_plus_atmosphere", placeId, reason:"qualification" });
        return place;
      },
      async saveRow(placeId, fields, { scoreData }){
        const { score=0, bucket="", discoverySource="" }=scoreData||{};
        // qualification_status comes only from qualifyVenueFromEnrichment() — never from
        // scoreVenueCandidate(). candidate_bucket (from scoring) is stored separately and
        // does not gate future enrichment; venues scored "excluded" are never passed to
        // this function by runBackgroundEnrichment, but remain eligible if the user taps
        // them or if they resurface in a future search with a changed discoverySource.
        // fields: a storable qualification_status (never rejected_*, which the
        // database refuses from the public key) plus placeFacts(): true/false only
        // when Places said so explicitly, otherwise null.
        await saveVenueQualificationToSupabase(placeId,{
          ...fields,
          last_enriched_at: new Date().toISOString(),
          enrichment_source: "places_api",
          candidate_score: score||null,
          candidate_bucket: bucket||null,
          discovery_source: discoverySource||null
        });
      },
      onCacheHit(placeId, qualStatus, { enrichmentType, enrichmentReason, scoreData }){
        const { score=0, bucket="", discoverySource="" }=scoreData||{};
        logEnrichmentEvent({
          placeId,discoverySource,candidateScore:score,candidateBucket:bucket,
          wasEnriched:false,enrichmentReason,enrichmentType,
          qualificationStatus:qualStatus,apiCallType:"",fieldMaskUsed:"",
          cacheHit:true,cacheMiss:false
        });
        if(allVenues[placeId]) allVenues[placeId].qualificationStatus=qualStatus;
      },
      onEnriched(placeId, place, qualificationStatus, { enrichmentType, enrichmentReason, scoreData }){
        const { score=0, bucket="", discoverySource="" }=scoreData||{};
        const venue=allVenues[placeId];
        if(venue){
          venue.qualificationStatus=qualificationStatus;
          if(typeof place.outdoorSeating==="boolean") venue.outdoorSeating=place.outdoorSeating;
          if(typeof place.servesBeer==="boolean") venue.servesBeer=place.servesBeer;
          if(typeof place.servesWine==="boolean") venue.servesWine=place.servesWine;
          if(typeof place.servesCocktails==="boolean") venue.servesCocktails=place.servesCocktails;
          allVenues[placeId]={ ...allVenues[placeId], ...venue };
        }
        logEnrichmentEvent({
          placeId,displayName:allVenues[placeId]?.name||"",
          discoverySource,candidateScore:score,candidateBucket:bucket,
          wasEnriched:true,enrichmentReason,enrichmentType,
          qualificationStatus,apiCallType:"place_details",
          fieldMaskUsed:PLACE_QUALIFICATION_FIELDS.join(","),
          cacheHit:false,cacheMiss:true
        });
      }
    });
    return qualificationEnricher;
  }

  // Cache-first: a "rejected_" row is always returned as-is with no Places call;
  // a "confirmed" row is reused while fresh; anything else is checked with Places.
  async function enrichPlaceQualification(placeId, enrichmentType, enrichmentReason, scoreData){
    if(!placeId) return null;
    try{
      return await getQualificationEnricher()(placeId,enrichmentType,enrichmentReason,scoreData);
    } catch(e){
      if(DEV_PLACES_LOGGING) console.warn("[Enrichment] enrichPlaceQualification failed:",placeId,e);
      return null;
    }
  }

  async function runBackgroundEnrichment(venues, requestId, { maxThisLoad=MAX_BACKGROUND_ENRICHMENTS_PER_LOAD }={}){
    if(!venues||!venues.length) return;
    if(backgroundEnrichmentSessionCount>=MAX_BACKGROUND_ENRICHMENTS_PER_SESSION) return;
    let loadCount=0;
    // confirmedSupplyInAreaIsLow: real computed value — counts venues in the current
    // visible area that have qualificationStatus === "confirmed" in allVenues.
    const confirmedCount=venues.filter(v=>allVenues[v.id]?.qualificationStatus==="confirmed").length;
    const areaHasEnoughConfirmed=confirmedCount>=MIN_CONFIRMED_RESULTS;
    const mediumConfidence=venues.filter(v=>(venueScoreCache.get(v.id)?.bucket)==="medium_confidence");
    for(const venue of mediumConfidence){
      if(requestId!==activeRequestId) return;
      if(loadCount>=maxThisLoad) break;
      if(backgroundEnrichmentSessionCount>=MAX_BACKGROUND_ENRICHMENTS_PER_SESSION) break;
      const sd=venueScoreCache.get(venue.id)||{};
      const result=await enrichPlaceQualification(venue.id,"background","medium_confidence_background",sd);
      if(result&&!result.cacheHit){
        loadCount++;
        backgroundEnrichmentSessionCount++;
      }
    }
    // obvious_fit enrichment triggers implemented here:
    //   confirmedSupplyInAreaIsLow → !areaHasEnoughConfirmed (computed above)
    //   venueIsInTopResults → .slice(0,5) on distance-ordered results (Google ranks by distance)
    //   userTappedVenue → handled in showVenueCard via enrichPlaceQualification directly
    //
    // NOT YET IMPLEMENTED (future work):
    //   venueHasHighImpressionCount — requires a per-venue impression counter tracked
    //     across renders; view_count in venue_details counts Supabase cache hits only.
    //     Until implemented, high-impression obvious_fit venues only get enriched via
    //     the confirmedSupplyInAreaIsLow or userTappedVenue paths.
    //   manualRefreshJob — no admin job runner exists yet; flag always treated as false.
    if(!areaHasEnoughConfirmed){
      const topObviousFit=venues
        .filter(v=>(venueScoreCache.get(v.id)?.bucket)==="obvious_fit")
        .slice(0,5);
      for(const venue of topObviousFit){
        if(requestId!==activeRequestId) return;
        if(loadCount>=maxThisLoad) break;
        if(backgroundEnrichmentSessionCount>=MAX_BACKGROUND_ENRICHMENTS_PER_SESSION) break;
        const sd=venueScoreCache.get(venue.id)||{};
        const result=await enrichPlaceQualification(venue.id,"targeted","confirmed_supply_low",sd);
        if(result&&!result.cacheHit){
          loadCount++;
          backgroundEnrichmentSessionCount++;
        }
      }
    }
  }

  function isDryVenue(tags={}){
    const amenity=(tags.amenity||"").toLowerCase();
    if(!shouldRequireAlcohol(amenity,tags)) return false;
    const t=x=>(x||"").toLowerCase();
    const alcoholFields=[tags.alcohol,tags["serves:alcohol"],tags["alcohol:beer"],tags["drink:beer"],tags["drink:wine"],tags["drink:cocktail"],tags["drink:spirits"],tags["drink:liquor"],tags["drink:alcohol"],tags["alcohol:spirits"]];
    if(alcoholFields.some(v=>["no","none","0"].includes(t(v)))) return true;
    if(t(tags.diet)==="no_alcohol"||t(tags["diet:alcohol_free"])==="yes") return true;
    if(["restaurant","cafe","fast_food","food_court"].includes(amenity)&&t(tags.licensed)==="no") return true;
    if(t(tags.alcohol)==="permissive"||t(tags.alcohol)==="customers") return false;
    return false;
  }
  function shouldRequireOutdoor(amenity){
    return ["biergarten","bar","pub","restaurant","cafe","fast_food","food_court","nightclub","ice_cream","brewery"].includes(amenity);
  }
  function shouldRequireAlcohol(amenity,tags={}){
    if(["biergarten","bar","pub","nightclub","brewery","microbrewery"].includes(amenity)) return true;
    if(amenity==="restaurant"||amenity==="cafe") return hasOutdoorHints(tags);
    return false;
  }
  function isClosed(tags={}){
    const t=x=>(x||"").toLowerCase();
    if(t(tags.disused)==="yes"||t(tags.abandoned)==="yes"||t(tags.closed)==="yes") return true;
    if(tags["disused:amenity"]||tags["abandoned:amenity"]||tags["was:amenity"]) return true;
    const op=t(tags.operational_status);
    if(op&&/closed|temporarily closed|permanently closed/.test(op)) return true;
    const oh=t(tags.opening_hours||"").trim();
    if(/^\s*closed\s*$/i.test(oh)) return true;
    if(t(tags["contact:status"])==="closed") return true;
    return false;
  }
  function pruneAllVenues(){
    const keys=Object.keys(allVenues);
    if(keys.length<=ALLVENUES_MAX_SIZE) return;
    const now=Date.now();
    const evictable=keys
      .filter(id=>!markerLastSeenAt.has(id)||(now-markerLastSeenAt.get(id))>ALLVENUES_EVICT_AGE_MS)
      .sort((a,b)=>(markerLastSeenAt.get(a)||0)-(markerLastSeenAt.get(b)||0));
    const toRemove=evictable.slice(0,keys.length-ALLVENUES_MAX_SIZE);
    for(const id of toRemove){
      delete allVenues[id];
      markerLastSeenAt.delete(id);
    }
  }

  function mergeVenues(list){
    let added=0;
    const now=Date.now();
    for(const v of list){
      if(!v||isGloballyExcludedVenue(v)) continue;
      // Keep a lightweight "last seen" timestamp so markers can be reused and only purged after prolonged absence.
      markerLastSeenAt.set(v.id,now);
      if(!allVenues[v.id]){
        allVenues[v.id]=v;
        added++;
      } else {
        allVenues[v.id]={...allVenues[v.id],...v};
      }
    }
    pruneAllVenues();
    if(added) saveLocal(VENUE_CACHE_KEY,allVenues);
  }

  function clearMarkersLayer(){
    pendingMarkerRenderToken++;
    clearMarkerClusterer();
    markersById.forEach(marker=>marker.setMap(null));
    markersById.clear();
    markerLastSeenAt.clear();
    shownVenueIds.clear();
    markersLayer=[];
  }

  function clearCrawlLayer(){
    crawlLayer.forEach(marker=>marker.setMap(null));
    crawlLayer=[];
  }

  function ensureCrawlLayer(){
    if(!map) return [];
    return crawlLayer;
  }

  function fitMapToCrawlVenues(venues,{ enforceMaxZoom=true }={}){
    if(!map||!Array.isArray(venues)||venues.length===0) return;
    const bounds=new google.maps.LatLngBounds();
    let points=0;
    venues.forEach((venue)=>{
      if(typeof venue?.lat!=="number"||typeof venue?.lng!=="number") return;
      bounds.extend({ lat: venue.lat, lng: venue.lng });
      points++;
    });
    if(points===0) return;
    map.fitBounds(bounds,{ top:72,right:72,bottom:180,left:72 });
    if(enforceMaxZoom){
      google.maps.event.addListenerOnce(map,"idle",()=>{
        const maxZoom=16;
        if(map.getZoom()>maxZoom) map.setZoom(maxZoom);
      });
    }
  }

  function scheduleCrawlFit(reason="load"){
    if(!isCrawlMode||!crawlState?.venues?.length) return;
    if(reason==="load"&&hasAutoFitCrawlOnLoad) return;
    pendingCrawlFitReason=reason;
    requestAnimationFrame(()=>{
      if(pendingCrawlFitReason!==reason) return;
      pendingCrawlFitReason=null;
      if(reason==="load") hasAutoFitCrawlOnLoad=true;
      fitMapToCrawlVenues(crawlState.venues,{ enforceMaxZoom: reason!=="refresh" });
    });
  }

  function enterCrawlMode({ autoFit=false }={}){
    if(!crawlState?.venues?.length) return;
    isCrawlMode=true;
    hideVenueCard();
    clearMarkersLayer();
    renderCrawlMarkers();
    showCrawlControls();
    if(autoFit) scheduleCrawlFit("load");
  }

  function exitCrawlMode(){
    isCrawlMode=false;
    clearCrawlLayer();
    hideCrawlCard();
    if(crawlListPanel) crawlListPanel.classList.add("hidden");
    renderMarkers();
    showCrawlControls();
  }

  function clearCrawlAndReturnToMap(){
    dismissAllSharedCrawlLoading("user_close_crawl");
    if(!crawlState) return;
    const confirmed=window.confirm("Clear this pub crawl?");
    if(!confirmed) return;
    clearCrawlNotifications();
    crawlState=null;
    crawlBuildStartTime=null;
    hasAutoFitCrawlOnLoad=false;
    pendingCrawlFitReason=null;
    if(crawlAddPanel) crawlAddPanel.classList.add("hidden");
    exitCrawlMode();
    const url=new URL(window.location.href);
    let didChange=false;
    if(url.searchParams.has("crawl")){
      url.searchParams.delete("crawl");
      didChange=true;
    }
    if(url.searchParams.has("c")){
      url.searchParams.delete("c");
      didChange=true;
    }
    if(url.hash&&url.hash.startsWith("#c=")){
      url.hash="";
      didChange=true;
    }
    if(didChange) window.history.replaceState({}, "", url.toString());
    resetCrawlBuilderState();
  }

  function getMapCenter(){
    if(!map) return { lat: DEFAULT_VIEW.lat, lng: DEFAULT_VIEW.lng };
    const center=map.getCenter();
    return { lat: center.lat(), lng: center.lng() };
  }

  function getCrawlOrigin(){
    if(userLocation&&typeof userLocation.lat==="number") return userLocation;
    return getMapCenter();
  }


  function passesBaseCrawlFilters(place){
    return !!place && isValidCoord(place.lat,place.lng) && !isGloballyExcludedVenue(place);
  }
  function isOutdoorEligible(place){
    if(!place) return false;
    if(typeof place._hasOutdoor==="boolean") return place._hasOutdoor;
    return !!(place.outdoorLikely || place.hasOutdoor || getOutdoorLikely(place) || hasOutdoorHints(place.tags||{}));
  }
  function classifyCrawlEligibility(place){
    const passesBase=passesBaseCrawlFilters(place);
    const isOutdoor=passesBase && isOutdoorEligible(place);
    return {
      passesBase,
      isOutdoor,
      passesWhenOutdoorOnly: passesBase && isOutdoor
    };
  }

  function getVenuesInViewSnapshot(){
    if(!map) return Object.values(allVenues);
    const bounds=map.getBounds();
    if(!bounds) return Object.values(allVenues);
    return Object.values(allVenues).filter((venue)=>{
      if(!passesBaseCrawlFilters(venue)) return false;
      if(!Number.isFinite(venue.lat)||!Number.isFinite(venue.lng)) return false;
      return bounds.contains(new google.maps.LatLng(venue.lat,venue.lng));
    });
  }

  async function ensureOutdoorFlags(candidates=[]){
    const list=Array.isArray(candidates)?candidates:[];
    list.forEach((venue)=>{
      if(venue&&typeof venue._hasOutdoor!=="boolean"){
        venue._hasOutdoor=!!(venue.outdoorLikely||venue.hasOutdoor||getOutdoorLikely(venue)||hasOutdoorHints(venue.tags||{}));
      }
    });
    return list;
  }

  function chooseCrawlVenuesFromList(list,origin,count=4){
    const venues=(Array.isArray(list)?list:[]).slice().filter(v=>passesBaseCrawlFilters(v));
    if(venues.length===0) return [];
    return venues
      .map(v=>({ venue:v, distance:haversine(origin.lat,origin.lng,v.lat,v.lng) }))
      .sort((a,b)=>a.distance-b.distance)
      .map(item=>item.venue)
      .slice(0,count);
  }



  function selectCrawlVenuesWithOutdoorRule(venues,count,{ includeNoOutdoor=false }={}){
    const selected=[];
    const usedAddresses=new Set();
    const maxNonOutdoor=Math.floor(count/2);
    let nonOutdoorSelected=0;
    const addVenueIfEligible=(venue,requireOutdoor)=>{
      if(selected.length>=count) return;
      const eligibility=classifyCrawlEligibility(venue);
      if(!eligibility.passesBase) return;
      if(requireOutdoor && !eligibility.isOutdoor) return;
      if(!requireOutdoor && eligibility.isOutdoor) return;
      const key=normalizeAddressKey(venue);
      if(!key||usedAddresses.has(key)) return;
      if(!eligibility.isOutdoor){
        if(!includeNoOutdoor || nonOutdoorSelected>=maxNonOutdoor) return;
        nonOutdoorSelected+=1;
      }
      usedAddresses.add(key);
      selected.push(venue);
    };
    venues.forEach(venue=>addVenueIfEligible(venue,true));
    if(includeNoOutdoor && selected.length<count){
      venues.forEach(venue=>addVenueIfEligible(venue,false));
    }
    return { selected, maxNonOutdoor, nonOutdoorSelected };
  }
  function chooseCrawlVenues(origin,count=4){
    return chooseCrawlVenuesFromList(Object.values(allVenues),origin,count);
  }

  function annotateCrawlVenue(venue){
    const classification=classifyPlace(venue);
    const crawlFallback=preferPubsAndBarsForCrawls ? !classification.isPubBar : false;
    return {
      ...venue,
      crawlFallback,
      crawlPubBarReason: classification.reason
    };
  }

  function selectCrawlVenuesWithPubPreference(venues,count){
    const pubBars=[];
    const fallbacks=[];
    venues.forEach((venue)=>{
      const classification=classifyPlace(venue);
      if(classification.isPubBar){
        pubBars.push({ venue, classification });
      } else {
        fallbacks.push({ venue, classification });
      }
    });
    const selectedPubBars=pubBars.slice(0,count);
    const remaining=count-selectedPubBars.length;
    const selectedFallbacks=remaining>0 ? fallbacks.slice(0,remaining) : [];
    const selected=[
      ...selectedPubBars.map(({ venue, classification })=>({
        ...venue,
        crawlFallback:false,
        crawlPubBarReason: classification.reason
      })),
      ...selectedFallbacks.map(({ venue, classification })=>({
        ...venue,
        crawlFallback:true,
        crawlPubBarReason: classification.reason
      }))
    ];
    return {
      selected,
      pubBarCount:selectedPubBars.length,
      fallbackCount:selectedFallbacks.length,
      totalPubBars:pubBars.length
    };
  }

  function orderCrawlVenuesWithPubPreference(venues,origin,mode,startAt,maxStepMeters,options={}){
    const pubBars=venues.filter(venue=>!venue.crawlFallback);
    const fallbacks=venues.filter(venue=>venue.crawlFallback);
    if(!pubBars.length){
      return orderVenues(fallbacks,origin,mode,startAt,maxStepMeters,options);
    }
    const orderedPubs=orderVenues(pubBars,origin,mode,startAt,maxStepMeters,options);
    if(!orderedPubs.ok) return orderedPubs;
    if(!fallbacks.length) return orderedPubs;
    const fallbackOrigin=orderedPubs.venues[orderedPubs.venues.length-1];
    const orderedFallbacks=orderVenues(fallbacks,fallbackOrigin,mode,startAt,maxStepMeters,options);
    if(!orderedFallbacks.ok) return orderedFallbacks;
    return {
      ok:true,
      venues:[...orderedPubs.venues,...orderedFallbacks.venues],
      maxStepDistanceMeters: Math.max(
        orderedPubs.maxStepDistanceMeters || 0,
        orderedFallbacks.maxStepDistanceMeters || 0
      )
    };
  }

  function runCrawlSelectionAssertions(){
    const warn=(message)=>console.warn(`[CrawlTest] ${message}`);
    const assert=(condition,message)=>{ if(!condition) warn(message); };
    const typedPub={ name:"The Local Bar", types:["bar"] };
    const namedPub={ name:"Sunset Tavern", types:["establishment"] };
    const restaurant={ name:"Arms Cafe", types:["restaurant"] };
    assert(classifyPlace(typedPub).isPubBar,"Expected bar type to classify as pub/bar.");
    assert(classifyPlace(namedPub).isPubBar,"Expected name hint to classify as pub/bar when types are generic.");
    assert(!classifyPlace(restaurant).isPubBar,"Expected restaurant type to stay non pub/bar.");
    const sampleVenues=[
      { id:"1", name:"Pub A", types:["bar"] },
      { id:"2", name:"Cafe", types:["cafe"] },
      { id:"3", name:"Pub B", types:["pub"] }
    ];
    const fullPubs=selectCrawlVenuesWithPubPreference(sampleVenues,2);
    assert(fullPubs.selected.length===2 && fullPubs.selected.every(v=>!v.crawlFallback),"Expected pub-only crawl when enough pubs.");
    const mixed=selectCrawlVenuesWithPubPreference(sampleVenues,3);
    assert(mixed.selected[0] && !mixed.selected[0].crawlFallback && mixed.selected[2]?.crawlFallback,"Expected pubs first then fallback venues.");
    const noPubs=selectCrawlVenuesWithPubPreference([{ id:"1", name:"Cafe", types:["cafe"] }],1);
    assert(noPubs.selected[0]?.crawlFallback,"Expected fallback when no pubs.");
    const outdoorMix=[
      { id:"o1", name:"Outdoor 1", lat:0, lng:0, outdoorLikely:true, address:"1 Main" },
      { id:"o2", name:"Outdoor 2", lat:0, lng:0.001, outdoorLikely:true, address:"2 Main" },
      { id:"o3", name:"Outdoor 3", lat:0, lng:0.002, outdoorLikely:true, address:"3 Main" },
      { id:"n1", name:"Indoor 1", lat:0, lng:0.003, outdoorLikely:false, address:"4 Main" },
      { id:"n2", name:"Indoor 2", lat:0, lng:0.004, outdoorLikely:false, address:"5 Main" },
      { id:"n3", name:"Indoor 3", lat:0, lng:0.005, outdoorLikely:false, address:"6 Main" }
    ];
    const limitedMix=selectCrawlVenuesWithOutdoorRule(outdoorMix,5,{ includeNoOutdoor:true });
    assert(limitedMix.selected.filter(v=>!classifyCrawlEligibility(v).isOutdoor).length<=2,"Expected max non-outdoor cap floor(N/2) for size 5.");
    const outdoorOnly=selectCrawlVenuesWithOutdoorRule(outdoorMix,4,{ includeNoOutdoor:false });
    assert(outdoorOnly.selected.every(v=>classifyCrawlEligibility(v).isOutdoor),"Expected outdoor-only selection when toggle is off.");
  }
  if(DEV_CRAWL_LOGGING) runCrawlSelectionAssertions();

  function getCrawlCandidatesFromStore(center,radiusMeters){
    const totalVenuesInStore=Object.values(allVenues).length;
    const withValidCoords=Object.values(allVenues).filter(v=>v&&isValidCoord(v.lat,v.lng));
    const candidatesAfterTypeFilter=withValidCoords.filter(v=>passesBaseCrawlFilters(v));
    const withinRadius=candidatesAfterTypeFilter.filter(v=>{
      const distance=haversineMeters(center.lat,center.lng,v.lat,v.lng);
      return Number.isFinite(distance) && distance<=radiusMeters;
    });
    const candidatesAfterAnyOtherFilter=withinRadius;
    const candidatesAfterDedup=selectUniqueAddressVenues(candidatesAfterAnyOtherFilter,candidatesAfterAnyOtherFilter.length);
    return {
      candidates: candidatesAfterDedup,
      stats: {
        totalVenuesInStore,
        candidatesWithValidCoords: withValidCoords.length,
        candidatesAfterTypeFilter: candidatesAfterTypeFilter.length,
        candidatesAfterAnyOtherFilter: candidatesAfterAnyOtherFilter.length,
        candidatesAfterDedup: candidatesAfterDedup.length
      }
    };
  }

  async function generateCrawlVenuesFromList(list,origin,count,startAt,orderMode,{ refresh=false, currentVenueIds=[], maxStepMeters=CRAWL_MAX_STEP_METERS, areaContext="build" }={}){
    const baseList=(Array.isArray(list)?list:[]).slice();
    const includeNonOutdoor=shouldIncludeNoOutdoorVenues();
    const maxNonOutdoor=Math.floor(count/2);
    const logResult=(extra={})=>{
      if(!DEBUG_CRAWL) return;
      console.log("[CrawlDebug]",{
        areaContext,
        N: count,
        maxDistance: maxStepMeters,
        toggleIncludeNoOutdoor: includeNonOutdoor,
        maxNonOutdoor,
        cachedInViewCount: baseList.length,
        baseFilteredCount: extra.baseFilteredCount ?? 0,
        dedupedCount: extra.dedupedCount ?? 0,
        outdoorCount: extra.outdoorCount ?? 0,
        nonOutdoorCount: extra.nonOutdoorCount ?? 0,
        reasonIfFail: extra.reasonIfFail ?? null,
        stepIfFail: extra.stepIfFail ?? null
      });
    };
    if(!baseList.length){
      logResult({ reasonIfFail:"NOT_ENOUGH_CANDIDATES" });
      return { ok:false, reason:"NOT_ENOUGH_CANDIDATES", venues: [] };
    }
    await ensureOutdoorFlags(baseList);
    let selectionPool=baseList.filter(v=>passesBaseCrawlFilters(v));
    if(refresh&&selectionPool.length>count){
      const currentSet=new Set(currentVenueIds||[]);
      const alternates=selectionPool.filter(v=>!currentSet.has(v.id));
      if(alternates.length>=count) selectionPool=alternates;
    }
    const dedupedPool=selectUniqueAddressVenues(selectionPool.slice(),selectionPool.length);
    const outdoorCandidates=dedupedPool.filter(v=>classifyCrawlEligibility(v).isOutdoor);
    const nonOutdoorCandidates=dedupedPool.filter(v=>!classifyCrawlEligibility(v).isOutdoor);
    if(!includeNonOutdoor && outdoorCandidates.length<count){
      logResult({
        baseFilteredCount: selectionPool.length,
        dedupedCount: dedupedPool.length,
        outdoorCount: outdoorCandidates.length,
        nonOutdoorCount: nonOutdoorCandidates.length,
        reasonIfFail:"insufficient outdoor venues"
      });
      return { ok:false, reason:"NOT_ENOUGH_CANDIDATES", venues: outdoorCandidates.slice(0,count), stepIfFail: 0 };
    }
    if(includeNonOutdoor && outdoorCandidates.length+Math.min(nonOutdoorCandidates.length,maxNonOutdoor)<count){
      logResult({
        baseFilteredCount: selectionPool.length,
        dedupedCount: dedupedPool.length,
        outdoorCount: outdoorCandidates.length,
        nonOutdoorCount: nonOutdoorCandidates.length,
        reasonIfFail:"nonOutdoor cap prevents completion"
      });
      return { ok:false, reason:"NOT_ENOUGH_CANDIDATES", venues: dedupedPool.slice(0,count), stepIfFail: 0 };
    }
    const candidatePool=includeNonOutdoor ? dedupedPool.slice() : outdoorCandidates.slice();
    const graphReadyCandidates=chooseCrawlVenuesFromList(candidatePool.slice(),origin,Math.min(candidatePool.length,160));
    if(DEBUG_CRAWL && candidatePool.length>graphReadyCandidates.length){
      console.log("[CrawlDebug] graph candidate cap",{ originalCount: candidatePool.length, cappedTo: graphReadyCandidates.length });
    }
    const graph=buildVenueGraph(graphReadyCandidates,maxStepMeters);
    const buildResult=buildCrawlWithSeeds({
      candidates: graphReadyCandidates,
      graph,
      N: count,
      includeNoOutdoor: includeNonOutdoor,
      maxNonOutdoor,
      mode: orderMode,
      startAt,
      maxDistance: maxStepMeters,
      maxSeeds: 25,
      areaContext,
      origin
    });
    logResult({
      baseFilteredCount: selectionPool.length,
      dedupedCount: dedupedPool.length,
      outdoorCount: outdoorCandidates.length,
      nonOutdoorCount: nonOutdoorCandidates.length,
      reasonIfFail: buildResult.ok ? null : (buildResult.reason || "NO_VALID_PATH_WITHIN_CONSTRAINTS"),
      stepIfFail: buildResult.ok ? null : (buildResult.stepIfFail ?? null)
    });
    return buildResult;
  }


  function generateCrawlVenues(origin,count,startAt,orderMode,options){
    return generateCrawlVenuesFromList(getVenuesInViewSnapshot(),origin,count,startAt,orderMode,{ maxStepMeters: CRAWL_MAX_STEP_METERS, ...options });
  }

  function buildCrawlState(venues,startAt,originInfo=null,orderMode="location",maxStepDistanceMeters=CRAWL_MAX_STEP_METERS){
    const filtered=Array.isArray(venues) ? venues.filter(v=>v&&!isGloballyExcludedVenue(v)) : [];
    const uniqueVenues=[];
    const usedAddresses=new Set();
    filtered.forEach((venue)=>{
      const key=normalizeAddressKey(venue);
      if(!key||usedAddresses.has(key)) return;
      usedAddresses.add(key);
      uniqueVenues.push(annotateCrawlVenue(venue));
    });
    if((DEBUG_FILTERS||DEV_PLACES_LOGGING)&&uniqueVenues.length!==filtered.length){
      console.log(`[Crawl] removed ${filtered.length-uniqueVenues.length} duplicate-address venues from crawl.`);
    }
    const normalized=uniqueVenues.map((venue,index)=>({
      ...venue,
      crawlIndex:index,
      address: venue.address || formatAddress(venue.tags||{}),
      hangMinutes:CRAWL_DEFAULT_HANG_MINUTES,
      remind:false
    }));
    const pubBarCount=normalized.filter(venue=>!venue.crawlFallback).length;
    const fallbackCount=normalized.length-pubBarCount;
    crawlState={
      venues: normalized,
      startAt,
      origin: originInfo,
      orderMode,
      maxStepDistanceMeters,
      pubBarCount,
      fallbackCount
    };
    updateCrawlSchedule();
  }

  function updateCrawlSchedule(){
    if(!crawlState||!crawlState.venues) return;
    let cursor=crawlState.startAt instanceof Date ? new Date(crawlState.startAt) : new Date();
    crawlState.venues.forEach((venue)=>{
      const start=new Date(cursor);
      const end=new Date(cursor.getTime()+venue.hangMinutes*60000);
      venue.slot={ start, end };
      cursor=end;
    });
  }

  function getSunScore(venue,time){
    if(!venue||!time) return -Infinity;
    const { altitudeDeg }=sunPosition(venue.lat,venue.lng,time);
    return altitudeDeg;
  }

  function pickNextCrawlVenue(remaining,current,mode,startAt,maxStepMeters,{ topKRandom=3 }={}){
    const candidates=[];
    remaining.forEach((venue,index)=>{
      const distance=haversineMeters(current.lat,current.lng,venue.lat,venue.lng);
      if(Number.isFinite(distance) && distance<=maxStepMeters){
        candidates.push({ venue, index, distance, score: mode==="sun" ? getSunScore(venue,startAt) : -distance });
      }
    });
    if(!candidates.length) return null;
    const ranked=[...candidates].sort((a,b)=>{
      if(mode==="sun"){
        if(b.score!==a.score) return b.score-a.score;
        return a.distance-b.distance;
      }
      return a.distance-b.distance;
    });
    const pickPool=ranked.slice(0,Math.max(1,Math.min(topKRandom,ranked.length)));
    const chosen=pickPool[Math.floor(Math.random()*pickPool.length)];
    const [next]=remaining.splice(chosen.index,1);
    return { venue: next, distance: chosen.distance };
  }

  function orderVenues(venues,origin,mode,startAt,maxStepMeters,options={}){
    if(!Array.isArray(venues)) return { ok:false, reason:"OTHER", venues: [] };
    if(!isValidCoord(origin?.lat,origin?.lng)) return { ok:false, reason:"INVALID_COORDS", venues: [] };
    const { preferredSeedIds=[], topKRandom=3 }=options;
    const candidates=venues.filter(v=>v&&isValidCoord(v.lat,v.lng));
    if(candidates.length===0) return { ok:false, reason:"INVALID_COORDS", venues: [] };
    const seedRanked=[...candidates]
      .map((venue,index)=>({
        index,
        distance:haversineMeters(origin.lat,origin.lng,venue.lat,venue.lng)
      }))
      .filter(item=>Number.isFinite(item.distance))
      .sort((a,b)=>a.distance-b.distance);
    const seedIndices=new Set();
    preferredSeedIds.forEach((id)=>{
      const idx=candidates.findIndex(v=>v.id===id);
      if(idx>=0) seedIndices.add(idx);
    });
    seedRanked.slice(0,Math.min(10,seedRanked.length)).forEach(item=>seedIndices.add(item.index));
    if(mode==="sun"){
      const sunRanked=[...candidates]
        .map((venue,index)=>({ index, score:getSunScore(venue,startAt) }))
        .sort((a,b)=>b.score-a.score);
      sunRanked.slice(0,Math.min(5,sunRanked.length)).forEach(item=>seedIndices.add(item.index));
    }
    const maxSeeds=Math.min(20,candidates.length);
    while(seedIndices.size<maxSeeds){
      seedIndices.add(Math.floor(Math.random()*candidates.length));
    }
    let bestResult=null;
    for(const seedIndex of seedIndices){
      const seedVenue=candidates[seedIndex];
      if(!seedVenue) continue;
      const remaining=candidates.filter((_,idx)=>idx!==seedIndex);
      const firstDistance=haversineMeters(origin.lat,origin.lng,seedVenue.lat,seedVenue.lng);
      if(!Number.isFinite(firstDistance) || firstDistance>maxStepMeters) continue;
      const ordered=[seedVenue];
      let current=seedVenue;
      let maxDistance=firstDistance;
      let failed=false;
      while(remaining.length){
        const next=pickNextCrawlVenue(remaining,current,mode,startAt,maxStepMeters,{ topKRandom });
        if(!next){
          failed=true;
          break;
        }
        ordered.push(next.venue);
        if(next.distance>maxDistance) maxDistance=next.distance;
        current=next.venue;
      }
      if(!failed){
        const result={ ok:true, venues: ordered, maxStepDistanceMeters: Math.round(maxDistance) };
        if(!bestResult || result.maxStepDistanceMeters<bestResult.maxStepDistanceMeters){
          bestResult=result;
        }
      }
    }
    if(bestResult) return bestResult;
    return { ok:false, reason:"NO_VALID_PATH_WITHIN_CONSTRAINTS", venues: [] };
  }



  function createSeededRandom(seed=1){
    let state=(seed>>>0) || 1;
    return ()=>{
      state=(state+0x6D2B79F5)>>>0;
      let t=Math.imul(state^(state>>>15),1|state);
      t^=t+Math.imul(t^(t>>>7),61|t);
      return ((t^(t>>>14))>>>0)/4294967296;
    };
  }

  function getCrawlSignature(venues=[]){
    const ids=(Array.isArray(venues)?venues:[]).map(v=>String(v?.id||"").trim()).filter(Boolean).sort();
    return ids.join("|");
  }

  function rememberCrawlSignature(signature){
    if(!signature) return;
    recentCrawlSignatures=recentCrawlSignatures.filter(item=>item!==signature);
    recentCrawlSignatures.push(signature);
    if(recentCrawlSignatures.length>8){
      recentCrawlSignatures=recentCrawlSignatures.slice(-8);
    }
  }

  function buildVenueGraph(candidates,maxDistance){
    const list=(Array.isArray(candidates)?candidates:[]).slice();
    const neighbors=Array.from({ length:list.length },()=>[]);
    let edgeCount=0;
    for(let i=0;i<list.length;i++){
      for(let j=i+1;j<list.length;j++){
        const distance=haversineMeters(list[i].lat,list[i].lng,list[j].lat,list[j].lng);
        if(Number.isFinite(distance)&&distance<=maxDistance){
          neighbors[i].push(j);
          neighbors[j].push(i);
          edgeCount++;
        }
      }
    }
    const nodeCount=list.length;
    const avgDegree=nodeCount ? Number(((edgeCount*2)/nodeCount).toFixed(2)) : 0;
    if(DEBUG_CRAWL){
      console.log("[CrawlDebug] graph",{ nodeCount, edgeCount, avgDegree });
    }
    return { neighbors, nodeCount, edgeCount, avgDegree };
  }

  function computeDegreeRank(graph){
    return graph.neighbors.map((adj,index)=>({ index, degree: adj.length })).sort((a,b)=>b.degree-a.degree);
  }

  function rankNeighborCandidate(candidates,currentIndex,nextIndex,mode,startAt){
    const current=candidates[currentIndex];
    const next=candidates[nextIndex];
    const distance=haversineMeters(current.lat,current.lng,next.lat,next.lng);
    const sunScore=mode==="sun" ? getSunScore(next,startAt) : 0;
    const pubBonus=classifyPlace(next).isPubBar ? 0.25 : 0;
    const distanceScore=Number.isFinite(distance) ? -distance/1000 : -999;
    return sunScore+pubBonus+distanceScore;
  }

  function buildCrawlFromGraph({ candidates, graph, N, includeNoOutdoor, maxNonOutdoor, seed, mode, startAt }){
    const random=createSeededRandom(seed);
    const degreeRank=computeDegreeRank(graph);
    if(!degreeRank.length) return { ok:false, reason:"graph too sparse", stepIfFail:0, venues: [] };
    const topStart=degreeRank.slice(0,Math.min(10,degreeRank.length));
    const startPick=topStart[Math.floor(random()*topStart.length)] || degreeRank[0];
    const used=new Set();
    const path=[];
    let nonOutdoorCount=0;
    let currentIndex=startPick.index;
    const canAdd=(index)=>{
      const venue=candidates[index];
      const isOutdoor=classifyCrawlEligibility(venue).isOutdoor;
      if(!includeNoOutdoor) return isOutdoor;
      if(isOutdoor) return true;
      return nonOutdoorCount<maxNonOutdoor;
    };
    if(!canAdd(currentIndex)){
      return { ok:false, reason: includeNoOutdoor ? "nonOutdoor cap prevents completion" : "insufficient outdoor venues", stepIfFail:0, venues: [] };
    }
    const addVenue=(index)=>{
      const venue=candidates[index];
      if(!classifyCrawlEligibility(venue).isOutdoor) nonOutdoorCount+=1;
      path.push(venue);
      used.add(index);
    };
    addVenue(currentIndex);
    for(let step=1;step<N;step++){
      const feasible=(graph.neighbors[currentIndex]||[]).filter(idx=>!used.has(idx)&&canAdd(idx));
      if(!feasible.length){
        const capBlocked=(graph.neighbors[currentIndex]||[]).some(idx=>!used.has(idx)&&!classifyCrawlEligibility(candidates[idx]).isOutdoor);
        return { ok:false, reason: capBlocked ? "nonOutdoor cap prevents completion" : "no path length N exists under maxDistance", stepIfFail: step, venues: path };
      }
      const ranked=feasible
        .map(idx=>({ idx, score: rankNeighborCandidate(candidates,currentIndex,idx,mode,startAt), degree: graph.neighbors[idx]?.length||0 }))
        .sort((a,b)=>b.score-a.score||b.degree-a.degree);
      const pickPool=ranked.slice(0,Math.min(5,ranked.length));
      const chosen=pickPool[Math.floor(random()*pickPool.length)] || ranked[0];
      currentIndex=chosen.idx;
      addVenue(currentIndex);
    }
    return { ok:true, venues:path, maxStepDistanceMeters: Math.round(calcMaxLegDistance(path)) };
  }

  function calcMaxLegDistance(path=[]){
    let maxDistance=0;
    for(let i=1;i<path.length;i++){
      const distance=haversineMeters(path[i-1].lat,path[i-1].lng,path[i].lat,path[i].lng);
      if(Number.isFinite(distance)&&distance>maxDistance) maxDistance=distance;
    }
    return maxDistance;
  }

  function pathRespectsMaxDistance(path=[],maxDistance){
    for(let i=1;i<path.length;i++){
      const distance=haversineMeters(path[i-1].lat,path[i-1].lng,path[i].lat,path[i].lng);
      if(!Number.isFinite(distance)||distance>maxDistance) return false;
    }
    return true;
  }

  function buildCrawlWithSeeds({ candidates, graph, N, includeNoOutdoor, maxNonOutdoor, mode, startAt, maxDistance, maxSeeds=25, areaContext="build", origin }){
    let fallbackRecent=null;
    let lastReason="NO_VALID_PATH_WITHIN_CONSTRAINTS";
    let lastStep=null;
    for(let seed=1;seed<=maxSeeds;seed++){
      const attempt=buildCrawlFromGraph({ candidates, graph, N, includeNoOutdoor, maxNonOutdoor, seed, mode, startAt });
      if(!attempt.ok){
        lastReason=attempt.reason||lastReason;
        lastStep=attempt.stepIfFail??lastStep;
        continue;
      }
      const signature=getCrawlSignature(attempt.venues);
      const isRecent=signature && recentCrawlSignatures.includes(signature);
      if(isRecent && seed<=maxSeeds-3){
        fallbackRecent=fallbackRecent||attempt;
        if(DEBUG_CRAWL) console.log("[CrawlDebug] recent signature rejected",{ areaContext, seed, signature });
        continue;
      }
      const orderedAttempt=mode ? orderVenues(attempt.venues.slice(),origin||attempt.venues[0],mode,startAt,maxDistance,{ topKRandom: 1 }) : null;
      if(orderedAttempt?.ok && pathRespectsMaxDistance(orderedAttempt.venues,maxDistance)){
        attempt.venues=orderedAttempt.venues;
        attempt.maxStepDistanceMeters=Math.max(attempt.maxStepDistanceMeters||0,orderedAttempt.maxStepDistanceMeters||0);
      }
      rememberCrawlSignature(signature);
      return attempt;
    }
    if(fallbackRecent){
      rememberCrawlSignature(getCrawlSignature(fallbackRecent.venues));
      return fallbackRecent;
    }
    if(graph.nodeCount && graph.avgDegree<1.5) lastReason="graph too sparse";
    return { ok:false, reason:lastReason, stepIfFail:lastStep, venues: [] };
  }

  function clearCrawlNotifications(){
    crawlNotifications.forEach((timeoutId)=>clearTimeout(timeoutId));
    crawlNotifications.clear();
  }

  function scheduleCrawlReminder(venue){
    if(!venue||!venue.slot||!venue.slot.end) return;
    if(!("Notification" in window)) return;
    if(Notification.permission!=="granted") return;
    const delay=venue.slot.end.getTime()-Date.now();
    if(delay<=0) return;
    const timeoutId=setTimeout(()=>{
      new Notification("Time to move on",{
        body:`Head to the next venue after ${venue.name||"this stop"}.`,
        icon:"icons/apple-touch-icon.png"
      });
      crawlNotifications.delete(venue.id);
    },delay);
    crawlNotifications.set(venue.id,timeoutId);
  }

  function refreshCrawlReminders(){
    clearCrawlNotifications();
    if(!crawlState) return;
    crawlState.venues.forEach((venue,index)=>{
      if(index===crawlState.venues.length-1) return;
      if(venue.remind) scheduleCrawlReminder(venue);
    });
  }

  function serializeCrawl(){
    if(!crawlState||!crawlState.venues) return null;
      const data={
      startAt: crawlState.startAt instanceof Date ? crawlState.startAt.toISOString() : null,
      origin: crawlState.origin || null,
      orderMode: crawlState.orderMode || "location",
      venues: crawlState.venues.map(v=>({
        id:v.id,
        name:v.name,
        lat:v.lat,
        lng:v.lng,
        address: v.address || formatAddress(v.tags || {}),
        hangMinutes:v.hangMinutes
      }))
    };
    const json=JSON.stringify(data);
    return btoa(unescape(encodeURIComponent(json)));
  }

  function toRoundedCoord(value){
    const num=Number(value);
    if(!Number.isFinite(num)) return null;
    return Math.round(num*1e6)/1e6;
  }

  function base64UrlEncode(bytes){
    if(!(bytes instanceof Uint8Array)) throw new Error("SHARE_BASE64URL_INPUT_INVALID");
    let binary="";
    const chunkSize=0x8000;
    for(let i=0;i<bytes.length;i+=chunkSize){
      const chunk=bytes.subarray(i,i+chunkSize);
      binary+=String.fromCharCode(...chunk);
    }
    return btoa(binary).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");
  }

  function base64UrlDecode(token){
    if(typeof token!=="string"||!token) throw new Error("SHARED_LINK_TOKEN_INVALID");
    if(!/^[A-Za-z0-9_-]+$/.test(token)) throw new Error("SHARED_LINK_TOKEN_INVALID");
    const padded=token.padEnd(token.length+(4-token.length%4)%4,"=").replace(/-/g,"+").replace(/_/g,"/");
    const binary=atob(padded);
    const bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i+=1) bytes[i]=binary.charCodeAt(i);
    return bytes;
  }

  function encodeCrawlToken(skinnyPayload){
    if(!window.pako?.deflate) throw new Error("SHARED_LINK_ENCODER_UNAVAILABLE");
    const json=JSON.stringify(skinnyPayload);
    if(json.length>MAX_SHARED_DECOMPRESSED_CHARS) throw new Error("SHARE_PAYLOAD_TOO_LARGE");
    const utf8Bytes=new TextEncoder().encode(json);
    const deflated=window.pako.deflate(utf8Bytes);
    const token=base64UrlEncode(deflated);
    if(token.length>MAX_SHARED_COMPRESSED_CHARS) throw new Error("SHARE_PAYLOAD_TOO_LARGE");
    return token;
  }

  function decodeCrawlToken(token){
    if(!window.pako?.inflate) throw new Error("SHARED_LINK_DECODER_UNAVAILABLE");
    if(typeof token!=="string"||token.length>MAX_SHARED_COMPRESSED_CHARS) throw new Error("SHARED_LINK_TOO_LARGE");
    const deflated=base64UrlDecode(token);
    const inflated=window.pako.inflate(deflated);
    const json=new TextDecoder().decode(inflated);
    if(json.length>MAX_SHARED_DECOMPRESSED_CHARS) throw new Error("SHARED_LINK_TOO_LARGE");
    return JSON.parse(json);
  }

  function parseSharedCFromHash(){
    const hash=String(window.location.hash||"").replace(/^#/,"");
    if(!hash) return null;
    const params=new URLSearchParams(hash);
    const token=params.get("c");
    if(typeof token!=="string"||!token) return null;
    return token;
  }

  function safeParseUrlParamC(){
    const params=new URLSearchParams(window.location.search);
    const raw=params.get("c")||parseSharedCFromHash();
    if(typeof raw!=="string"||!raw) return null;
    if(!/^[A-Za-z0-9_-]+$/.test(raw)) return null;
    return raw;
  }

  function detectPendingSharedCrawl(){
    const token=safeParseUrlParamC();
    if(!token){
      if(isDebugShareMode()){
        pendingSharedCrawl={ token:"", debugState:{} };
        updateDebugShareState({ tokenPresent:false, tokenLength:0, decodeStatus:"n/a" });
      }
      return null;
    }
    pendingSharedCrawl={ token, startedAt: performance.now(), debugState:{} };
    updateDebugShareState({ tokenPresent:true, tokenLength:token.length, hydrationStatus:"pending" });
    return pendingSharedCrawl;
  }

  async function ensureGooglePlacesReady(timeoutMs=15000){
    const started=Date.now();
    while(Date.now()-started<timeoutMs){
      if(window.google?.maps && map){
        try{
          const { Place }=await google.maps.importLibrary("places");
          if(Place) return true;
        } catch {
          // wait and retry
        }
      }
      await sleep(100);
    }
    throw new Error("GOOGLE_PLACES_NOT_READY");
  }

  function clampSharedVenueCount(venues){
    if(!Array.isArray(venues)) return [];
    return venues.slice(0,MAX_SHARED_SKINNY_VENUES);
  }

  function buildSkinnySharedCrawlPayload(){
    if(!crawlState?.venues?.length) return null;
    const originLat=toRoundedCoord(crawlState.origin?.lat);
    const originLng=toRoundedCoord(crawlState.origin?.lng);
    const originPlaceId=typeof crawlState.origin?.placeId==="string"&&crawlState.origin.placeId.trim()
      ? crawlState.origin.placeId.trim()
      : null;
    const origin=(originLat!==null&&originLng!==null)
      ? {
        lat: originLat,
        lng: originLng,
        ...(crawlState.origin?.label ? { label: String(crawlState.origin.label).slice(0,80) } : {}),
        ...(originPlaceId ? { placeId: originPlaceId } : {})
      }
      : (originPlaceId ? { placeId: originPlaceId } : null);
    const venues=clampSharedVenueCount(crawlState.venues)
      .map((venue)=>{
        const placeId=typeof venue?.id==="string"&&venue.id.trim() ? venue.id.trim() : null;
        if(!placeId) return null;
        return {
          placeId,
          hangMinutes: Math.max(15,Math.round(Number(venue?.hangMinutes)||CRAWL_DEFAULT_HANG_MINUTES))
        };
      })
      .filter(Boolean);
    if(!venues.length) return null;
    return {
      v: SHARED_CRAWL_VERSION,
      startAt: crawlState.startAt instanceof Date ? crawlState.startAt.toISOString() : null,
      origin,
      orderMode: crawlState.orderMode || "location",
      venues
    };
  }

  function normalizeSharedVenue(venue,index){
    if(!venue||typeof venue!=="object") return null;
    const placeId=(typeof venue.placeId==="string"&&venue.placeId.trim())
      ? venue.placeId.trim()
      : (typeof venue.id==="string"&&venue.id.trim() ? venue.id.trim() : null);
    if(!placeId) return null;
    const hangMinutes=Math.max(15,Math.round(Number(venue.hangMinutes??venue.hang)||CRAWL_DEFAULT_HANG_MINUTES));
    return {
      placeId,
      hangMinutes,
      crawlIndex:index,
      ...(typeof venue.name==="string" ? { name: venue.name } : {}),
      ...(Number.isFinite(Number(venue.lat))&&Number.isFinite(Number(venue.lng)) ? { lat:Number(venue.lat), lng:Number(venue.lng) } : {})
    };
  }

  function normalizeSharedOrigin(origin){
    if(!origin||typeof origin!=="object") return null;
    const lat=toRoundedCoord(origin.lat);
    const lng=toRoundedCoord(origin.lng);
    const hasCoords=lat!==null&&lng!==null&&isValidCoord(lat,lng);
    const placeId=typeof origin.placeId==="string"&&origin.placeId.trim() ? origin.placeId.trim() : null;
    if(!hasCoords&&!placeId) return null;
    return {
      ...(hasCoords ? { lat, lng } : {}),
      ...(origin.label ? { label:String(origin.label).slice(0,80) } : {}),
      ...(placeId ? { placeId } : {})
    };
  }

  function normalizeSkinnyPayload(rawData){
    if(!rawData||typeof rawData!=="object") return null;
    const venues=clampSharedVenueCount(rawData.venues)
      .map((venue,index)=>normalizeSharedVenue(venue,index))
      .filter(Boolean);
    if(!venues.length) return null;
    const startAt=rawData.startAt ? new Date(rawData.startAt) : new Date();
    const validStartAt=startAt instanceof Date&&!Number.isNaN(startAt.getTime()) ? startAt : new Date();
    return {
      v: Number(rawData.v)||1,
      startAt: validStartAt,
      origin: normalizeSharedOrigin(rawData.origin),
      orderMode: rawData.orderMode||"location",
      venues
    };
  }

  function parsePlacesStatusFromError(err){
    const msg=String(err?.message||"");
    const match=msg.match(/PLACE_DETAILS_FAILED:([A-Z_]+)/);
    return match ? match[1] : "UNKNOWN_ERROR";
  }

  function getVenueFromCacheByPlaceId(placeId){
    const cached=allVenues?.[placeId];
    if(cached&&cached.name&&isValidCoord(cached.lat,cached.lng)) return cached;
    return null;
  }

  async function getVenueDetailsByPlaceId(placeId){
    try{
      const { Place }=await google.maps.importLibrary("places");
      const place=new Place({ id: placeId });
      await place.fetchFields({
        fields:[
          "id","displayName","location","types","primaryType","businessStatus",
          "shortFormattedAddress","formattedAddress","regularOpeningHours",
          "photos","utcOffsetMinutes"
        ]
      });
      logPlacesApiCall({ callType:"place_details", billingTier:"enterprise", placeId:placeId, reason:"saved_venue" });
      const normalized=normalizePlace(place);
      if(!normalized||!normalized.name||!isValidCoord(normalized.lat,normalized.lng)){
        throw new Error("PLACE_DETAILS_INVALID");
      }
      // Process opening hours and photos here so callers don't need a second fetchFields call.
      // fetchVenueDetails checks detailsFetched and will skip if already set.
      const openingHours=place.regularOpeningHours||null;
      const utcOffsetMinutes=typeof place.utcOffsetMinutes==="number" ? place.utcOffsetMinutes : null;
      const { status:hoursStatus, nextChangeText }=computeHoursStatus({ openingHours, utcOffsetMinutes });
      const weekdayHours=openingHours?.weekdayDescriptions||[];
      const hoursText=getTodayHoursText(weekdayHours,utcOffsetMinutes)||"";
      let openNow=isVenueOpenNow(openingHours?.periods||[]);
      if(typeof openNow!=="boolean") openNow=normalized.openNow;
      const detailPhoto=resolvePlacePhotoData(place,{ width: 1200, mode: "detail" });
      const enriched={
        ...normalized,
        openNow,
        hoursStatus,
        nextChangeText,
        hoursText,
        weekdayHours,
        utcOffsetMinutes,
        photo: detailPhoto||normalized.photo,
        photos: detailPhoto?.photos||normalized.photos||[],
        detailsFetched: true
      };
      saveVenueDetailsToSupabase(placeId,{
        name: place.displayName||normalized.name||null,
        weekday_hours: weekdayHours,
        periods: serializePeriodsForCache(openingHours?.periods||[]),
        utc_offset_minutes: utcOffsetMinutes,
        photos: serializePhotosForCache(normalizePlacePhotos(place,place.photos||[]))
      });
      return enriched;
    } catch(err){
      const msg=err?.message||String(err);
      throw msg.startsWith("PLACE_DETAILS_")?err:new Error(`PLACE_DETAILS_FAILED:${msg}`);
    }
  }

  function sleep(ms){
    return new Promise((resolve)=>setTimeout(resolve,ms));
  }

  async function getVenueDetailsByPlaceIdWithRetry(placeId,debugEntries){
    const cached=getVenueFromCacheByPlaceId(placeId);
    if(cached){
      if(debugEntries) debugEntries.push(`✅ ${placeId} loaded from cache`);
      return cached;
    }
    const delays=[0,250,750];
    let lastError=null;
    for(let attempt=0;attempt<delays.length;attempt+=1){
      if(delays[attempt]>0) await sleep(delays[attempt]);
      try{
        const venue=await getVenueDetailsByPlaceId(placeId);
        if(debugEntries) debugEntries.push(`✅ ${placeId} loaded (attempt ${attempt+1})`);
        return venue;
      } catch(err){
        lastError=err;
        const status=parsePlacesStatusFromError(err);
        if(debugEntries) debugEntries.push(`❌ ${placeId} failed (attempt ${attempt+1}) status=${status}`);
      }
    }
    throw lastError||new Error("PLACE_DETAILS_FAILED:UNKNOWN_ERROR");
  }

  async function mapWithConcurrency(items,concurrency,mapper){
    const list=Array.isArray(items)?items:[];
    const result=new Array(list.length);
    let cursor=0;
    const workers=Array.from({ length: Math.max(1,Math.min(concurrency,list.length||1)) },()=> (async()=>{
      while(true){
        const idx=cursor;
        cursor+=1;
        if(idx>=list.length) return;
        result[idx]=await mapper(list[idx],idx);
      }
    })());
    await Promise.all(workers);
    return result;
  }

  async function hydrateVenues(placeIdList,{ debugEntries }={}){
    const failures=[];
    const hydrated=await mapWithConcurrency(placeIdList,SHARED_CRAWL_REHYDRATE_CONCURRENCY,async(placeId,index)=>{
      try{
        const venue=await getVenueDetailsByPlaceIdWithRetry(placeId,debugEntries);
        return { index, venue };
      } catch(err){
        const status=parsePlacesStatusFromError(err);
        failures.push({ placeId, reason: err?.message||String(err), status, index });
        return null;
      }
    });
    return {
      hydrated: hydrated.filter(Boolean),
      failures
    };
  }

  async function hydrateCrawlFromSkinny(skinny,{ debug=false, debugMeta=[] }={}){
    const normalized=normalizeSkinnyPayload(skinny);
    if(!normalized) throw new Error("SHARED_LINK_INVALID");
    const debugEntries=debug ? [...debugMeta] : null;
    const placeIdList=normalized.venues.map((item)=>item.placeId);
    const hydrateStart=performance.now();
    const { hydrated, failures }=await hydrateVenues(placeIdList,{ debugEntries });
    const sortedHydrated=hydrated.sort((a,b)=>a.index-b.index).map(({ index, venue })=>{
      const item=normalized.venues[index];
      return annotateCrawlVenue({
        ...venue,
        crawlIndex:index,
        hangMinutes:item.hangMinutes,
        remind:false
      });
    });
    const filtered=filterGloballyExcludedVenues(sortedHydrated,"shared-link");
    const uniqueVenues=selectUniqueAddressVenues(filtered,filtered.length).map(annotateCrawlVenue);
    const hydrateMs=Math.round(performance.now()-hydrateStart);
    if(debug){
      console.log("[SharedCrawl][debug]",{ normalized, failures, hydrateMs, loaded: uniqueVenues.length });
    }
    updateDebugShareState({
      hydrationStatus:"done",
      hydratedCount: uniqueVenues.length,
      failedCount: failures.length,
      failureStatuses:[...new Set(failures.map((f)=>f.status))],
      failures: failures.map((f)=>`${f.placeId}:${f.status}`)
    });
    if(!uniqueVenues.length){
      const error=new Error("SHARED_LINK_ZERO_VENUES");
      error.failedPlaceIds=failures.map((f)=>f.placeId);
      error.failureStatuses=failures.map((f)=>f.status);
      throw error;
    }
    const pubBarCount=uniqueVenues.filter((venue)=>!venue.crawlFallback).length;
    const fallbackCount=uniqueVenues.length-pubBarCount;
    return {
      state: {
        venues: uniqueVenues,
        startAt: normalized.startAt,
        origin: normalized.origin,
        orderMode: normalized.orderMode,
        pubBarCount,
        fallbackCount
      },
      failedPlaceIds: failures.map((f)=>f.placeId),
      failedStatuses: failures.map((f)=>f.status),
      hydrateMs,
      debugEntries
    };
  }

  function buildHydratedCrawlState(rawData){
    if(!rawData||!Array.isArray(rawData.venues)) return null;
    const startAt=rawData.startAt ? new Date(rawData.startAt) : new Date();
    const validStartAt=startAt instanceof Date&&!Number.isNaN(startAt.getTime()) ? startAt : new Date();
    const origin=(rawData.origin&&isValidCoord(rawData.origin.lat,rawData.origin.lng))
      ? {
        lat:Number(rawData.origin.lat),
        lng:Number(rawData.origin.lng),
        ...(rawData.origin.label ? { label:String(rawData.origin.label) } : {})
      }
      : null;
    const orderMode=rawData.orderMode||"location";
    const normalizedVenues=rawData.venues
      .map((venue,index)=>normalizeSharedVenue(venue,index))
      .filter(Boolean)
      .map((venue)=>({
        id: venue.placeId,
        name: typeof venue.name==="string" ? venue.name : "",
        crawlIndex: venue.crawlIndex,
        hangMinutes: venue.hangMinutes,
        remind:false,
        ...(Number.isFinite(Number(venue.lat))&&Number.isFinite(Number(venue.lng)) ? { lat:Number(venue.lat), lng:Number(venue.lng) } : {})
      }))
      .filter(v=>!isGloballyExcludedVenue(v));
    if(!normalizedVenues.length) return null;
    const uniqueVenues=selectUniqueAddressVenues(normalizedVenues,normalizedVenues.length).map(annotateCrawlVenue);
    const pubBarCount=uniqueVenues.filter(venue=>!venue.crawlFallback).length;
    const fallbackCount=uniqueVenues.length-pubBarCount;
    return { venues: uniqueVenues, startAt:validStartAt, origin, orderMode, pubBarCount, fallbackCount };
  }

  function applyHydratedCrawlState(nextState,{ openList=true }={}){
    if(!nextState) return false;
    crawlState=nextState;
    updateCrawlSchedule();
    hasAutoFitCrawlOnLoad=false;
    enterCrawlMode({ autoFit:true });
    updateCrawlList();
    if(openList){
      const panel=ensureCrawlListPanel();
      panel.classList.remove("hidden");
    }
    return true;
  }

  async function waitForSharedCrawlRendered(){
    await new Promise((resolve)=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  }

  function showInvalidSharedCrawlMessage(message="Invalid shared crawl link (couldn’t decode)"){
    showSharedCrawlOverlay(message,{ isError:true, actions:[
      { label:"Return to map", onClick:()=>{ hideSharedCrawlLoading(); pendingSharedCrawl=null; } }
    ]});
  }

  function showSharedCrawlVenueLoadFailure(){
    showVenueStatus("error","Some venues couldn’t be loaded and were removed from this crawl.");
    setTimeout(()=>{
      if(pendingSharedCrawl?.token) return;
      hideVenueStatus();
    },5000);
  }

  function showSharedCrawlZeroResults(token){
    showSharedCrawlOverlay("This shared crawl couldn’t be loaded. (0 venues found)",{ isError:true, actions:[
      { label:"Try again", onClick:()=>{ loadSharedCrawlFromUrlToken(token,{ isRetry:true }); } },
      { label:"Return to map", onClick:()=>{ hideSharedCrawlLoading(); pendingSharedCrawl=null; } }
    ]});
  }

  async function hydrateCrawlFromCompactLink(token,{ isRetry=false }={}){
    if(!token) return false;
    const debug=isSharedCrawlDebugMode()||isDebugShareMode();
    updateDebugShareState({ hydrationStatus:"pending", tokenPresent:!!token, tokenLength:token.length });
    const decodeStarted=performance.now();
    try{
      await ensureGooglePlacesReady();
      const skinny=decodeCrawlToken(token);
      const decodedSize=JSON.stringify(skinny).length;
      const decodeMs=Math.round(performance.now()-decodeStarted);
      const decodedVenueCount=Array.isArray(skinny?.venues) ? skinny.venues.length : 0;
      const firstPlaceIds=(Array.isArray(skinny?.venues)?skinny.venues:[]).slice(0,3).map((v)=>v?.placeId||v?.id||"");
      updateDebugShareState({
        decodeStatus:"ok",
        decodeMessage:"",
        decodedVenueCount,
        firstPlaceIds
      });
      if(!Array.isArray(skinny?.venues)||!skinny.venues.length){
        if(isDebugShareMode()) console.log("[SharedCrawl][debugShare] decoded payload",skinny);
        throw new Error("SHARED_LINK_NO_VENUES");
      }
      if(debug){
        console.log("[SharedCrawl][debug] decode",{ decodeMs, decodedSize, venues: skinny?.venues?.length||0 });
      }
      const { state:nextState, failedPlaceIds, failedStatuses, hydrateMs }=await hydrateCrawlFromSkinny(skinny,{ debug, debugMeta: debug ? [`decodedSize=${decodedSize}`,`decodeMs=${decodeMs}`,`placeIds=${skinny?.venues?.length||0}`] : [] });
      const applied=applyHydratedCrawlState(nextState,{ openList:true });
      if(!applied) throw new Error("SHARED_LINK_INVALID");
      pendingSharedCrawl={ ...pendingSharedCrawl, token:"", debugState: pendingSharedCrawl?.debugState||{} };
      updateDebugShareState({ hydrationStatus:"done", hydratedCount: nextState.venues.length, failedCount: failedPlaceIds.length, failureStatuses:[...new Set(failedStatuses)], decodeStatus:"ok" });
      await waitForSharedCrawlRendered();
      hideSharedCrawlOverlay();
      hideSharedCrawlLoading(null,"success_rendered");
      showSharedCrawlInvite(nextState.origin?.label||"");
      if(failedPlaceIds.length){
        showSharedCrawlVenueLoadFailure();
      }
      if(debug){
        console.log("[SharedCrawl][debug] hydration result",{ hydrated: nextState.venues.length, failed: failedPlaceIds.length, hydrateMs, failedStatuses });
      }
      return true;
    } catch(err){
      const message=String(err?.message||"");
      console.warn("Unable to hydrate compact crawl link",err);
      updateDebugShareState({ decodeStatus:"error", decodeMessage:message, hydrationStatus:"done" });
      hideSharedCrawlLoading(null,"error");
      if(message==="SHARED_LINK_NO_VENUES"){
        showInvalidSharedCrawlMessage("Invalid shared crawl link (no venues in payload)");
      } else if(message.startsWith("SHARED_LINK_")||message.includes("TOKEN")||message.includes("decode")||message.includes("Unexpected token")||message.includes("GOOGLE_PLACES_NOT_READY")){
        showInvalidSharedCrawlMessage("Invalid shared crawl link (couldn’t decode)");
      } else if(message==="SHARED_LINK_ZERO_VENUES"){
        showSharedCrawlZeroResults(token);
      } else {
        showSharedCrawlZeroResults(token);
      }
      return false;
    } finally {
      // loading cleanup is handled by loadSharedCrawlFromUrlToken
    }
  }

  async function loadSharedCrawlFromUrlToken(token,{ isRetry=false }={}){
    if(!token) return false;
    const requestId=++sharedCrawlLoadRequestId;
    const loadingHandle=showSharedCrawlLoading();
    let timedOut=false;
    const timeoutId=setTimeout(()=>{
      if(requestId!==sharedCrawlLoadRequestId) return;
      timedOut=true;
      hideSharedCrawlLoading(loadingHandle,"timeout");
      showVenueStatus("error","Shared crawl is taking longer than expected…");
    },10000);
    try{
      const loaded=await hydrateCrawlFromCompactLink(token,{ isRetry });
      return loaded;
    } catch(err){
      console.warn("Shared crawl load pipeline failed",err);
      hideSharedCrawlLoading(loadingHandle,"error");
      return false;
    } finally {
      clearTimeout(timeoutId);
      if(!timedOut) hideSharedCrawlLoading(loadingHandle,"finally");
    }
  }

  async function hydrateCrawlFromLink(encoded){
    if(!encoded) return false;
    try{
      const json=decodeURIComponent(escape(atob(encoded)));
      const data=JSON.parse(json);
      const nextState=buildHydratedCrawlState(data);
      if(!nextState) return false;
      const applied=applyHydratedCrawlState(nextState,{ openList:true });
      if(!applied||!nextState.venues?.length) return false;
      await waitForSharedCrawlRendered();
      showSharedCrawlInvite(nextState.origin?.label||"");
      return true;
    } catch(err){
      console.warn("Unable to hydrate crawl link",err);
      return false;
    }
  }


  // Map
  function setupMap(){
    if(!document.getElementById("map")){ const m=document.createElement("div"); m.id="map"; m.style.position="absolute"; m.style.left="0"; m.style.right="0"; m.style.top="0"; m.style.bottom="0"; document.body.appendChild(m); }
    map=new google.maps.Map(document.getElementById("map"),{
      center:{ lat: DEFAULT_VIEW.lat, lng: DEFAULT_VIEW.lng },
      zoom: DEFAULT_VIEW.zoom,
      clickableIcons: false,
      styles:[
        { featureType: "poi", elementType: "labels.icon", stylers: [{ visibility: "off" }] },
        { featureType: "poi", elementType: "labels.text", stylers: [{ visibility: "off" }] }
      ]
    });
    markerScaledSize=new google.maps.Size(36, 47);
    markerAnchorPoint=new google.maps.Point(18, 47);
    markerIcon={
      url: MARKER_ICON_URL,
      scaledSize: markerScaledSize,
      anchor: markerAnchorPoint
    };
    map.addListener("idle",()=>{
      if(!locationResolved){
        pendingSearch=true;
        return;
      }
      if(!hasInitialMapLoad){
        hasInitialMapLoad=true;
        loadVisibleTiles({ immediate: true });
        return;
      }
      debouncedLoadVisible();
    });
    map.addListener("click",()=>{
      hideVenueCard();
      hideSearchCard();
      hideCrawlCard();
    });
    addLocateControl();
    centerOnUserIfAvailable();
    if(userLocation&&typeof userLocation.lat==="number") updateUserLocationMarker(userLocation.lat,userLocation.lng);
  }
  function debouncedLoadVisible(){
    if(moveTimer) clearTimeout(moveTimer);
    moveTimer=setTimeout(()=>loadVisibleTiles({ immediate: false }),MOVE_DEBOUNCE_MS);
  }

  async function loadVisibleTiles({ immediate=false }={}){
    if(!map) return;
    const requestId=++activeRequestId;
    activeSearchId=requestId;
    const perfStart=performance.now();
    const fetchReason=immediate ? "initial" : "map_move";
    perfLog("load start",{ requestId, immediate });
    const b=map.getBounds();
    if(!b){
      hideVenueStatus();
      return;
    }
    // Immediately render already-known venues that fall within the new bounds,
    // so the user sees markers instantly while fresh data loads.
    if(!immediate && Object.keys(allVenues).length){
      renderMarkers({ cacheStatus: "existing" });
    }
    const view=getSearchView(b);
    const renderCovered=(entry,cacheStatus)=>{
      const cachedFiltered=filterGloballyExcludedVenues(entry.venues||[],"cache");
      if(cachedFiltered.length) mergeVenues(cachedFiltered);
      renderMarkers({ perfStart, cacheStatus });
      if(cachedFiltered.length||getVenuesInViewSnapshot().length) hideVenueStatus();
      else showVenueStatus("empty","No sunny venues found here — try zooming out or moving the map.");
      trackEvent("venues_fetch_completed",{
        fetch_time_ms: Math.round(performance.now()-perfStart),
        results_count: cachedFiltered.length,
        cache_hit: true,
        reason: fetchReason
      });
      perfLog("cache hit",{ requestId, key: entry.key, ageMs: Date.now()-entry.ts });
    };

    // 1. Already searched (this cell, or an earlier search that provably covers the view).
    const covering=findSearchAreaCoverage(view);
    if(covering){
      renderCovered(covering,"hit");
      return;
    }
    // 2. Same area is being searched right now (e.g. a second idle while the first is loading).
    const inFlight=searchesInFlight.get(view.key);
    if(inFlight){
      showVenueStatus("loading","Loading venues…");
      const entry=await inFlight.catch(()=>null);
      if(requestId!==activeRequestId) return;
      if(entry) renderCovered(entry,"inflight");
      else hideVenueStatus();
      return;
    }
    // 3. Zoomed out too far to search usefully: show what we already know.
    const Tiles=getTiles();
    if(Tiles&&!Tiles.shouldSearchAtZoom(view.zoom)){
      renderMarkers({ perfStart, cacheStatus: "zoom-gated" });
      showVenueStatus("empty","Zoom in to find more sunny spots.");
      return;
    }
    // 4. Per-browser call budget (stops runaway loops and scripted abuse).
    const budget=getPlacesSearchBudget();
    if(budget&&!budget.canSpend(SEARCH_BUNDLE_CALLS)){
      renderMarkers({ perfStart, cacheStatus: "budget" });
      showVenueStatus("empty","You’ve explored a lot of the map! New areas will load again in a few minutes.");
      trackEvent("places_budget_exceeded",{ reason: fetchReason });
      return;
    }

    showVenueStatus("loading","Loading venues…");
    const meta={};
    const search=(async()=>{
      const places=await fetchPlacesForBounds(b,requestId,{
        logContext:{ reason: fetchReason, tileKey: view.key, zoom: view.zoom },
        meta
      });
      const normalized=places.map(normalizePlace).filter(Boolean);
      const filtered=filterGloballyExcludedVenues(normalized,"fetch");
      // Cache even if the user has moved on: these calls are already paid for.
      storeSearchArea(view,filtered,meta.nearbyDistancesM);
      return { key: view.key, ts: Date.now(), venues: filtered, filtered };
    })();
    searchesInFlight.set(view.key,search);
    try{
      const result=await search;
      if(requestId!==activeRequestId){
        // Not shown, but the results are cached, so returning here costs nothing.
        mergeVenues(result.filtered);
        perfLog("superseded load cached",{ requestId });
        return;
      }
      const filtered=result.filtered;
      if(filtered.length){
        mergeVenues(filtered);
        renderMarkers({ perfStart, cacheStatus: "miss" });
        hideVenueStatus();
        runBackgroundEnrichment(filtered,requestId,{ maxThisLoad: MAX_BACKGROUND_ENRICHMENTS_PER_LOAD }).catch(()=>{});
      } else {
        showVenueStatus("empty","No sunny venues found here — try zooming out or moving the map.");
      }
      trackEvent("venues_fetch_completed",{
        fetch_time_ms: Math.round(performance.now()-perfStart),
        results_count: filtered.length,
        reason: fetchReason
      });
    } catch(e){
      if(requestId!==activeRequestId) return;
      showVenueStatus("error","Couldn’t load venues. Please try again.");
      trackEvent("venues_fetch_completed",{
        fetch_time_ms: Math.round(performance.now()-perfStart),
        results_count: 0,
        reason: fetchReason
      });
      console.error("Places error:",e);
    } finally {
      if(searchesInFlight.get(view.key)===search) searchesInFlight.delete(view.key);
    }
  }

  function ensureDetailCard(){
    if(detailCard){
      stripLegacyRating(detailCard.container);
      return detailCard;
    }
    const existing=document.getElementById("venue-card");
    if(existing) existing.remove();
    const container=document.createElement("div");
    container.id="venue-card";
    container.className="venue-card hidden";
    container.innerHTML=`
      <div class="venue-card__inner">
        <div class="venue-card__handle"></div>
        <div class="venue-card__header">
          <div class="venue-card__title">
            <div class="venue-card__name-row">
              <div class="venue-card__name"></div>
              <div class="venue-card__rating-inline">
                <div class="rating-display hidden" aria-label="Outdoor area rating">
                  <div class="rating-display__stars">
                    <span class="rating-star rating-star--display" data-value="1">★</span>
                    <span class="rating-star rating-star--display" data-value="2">★</span>
                    <span class="rating-star rating-star--display" data-value="3">★</span>
                    <span class="rating-star rating-star--display" data-value="4">★</span>
                    <span class="rating-star rating-star--display" data-value="5">★</span>
                  </div>
                  <span class="rating-display__label"></span>
                </div>
              </div>
            </div>
            <div class="venue-card__distance hidden"></div>
            <div class="venue-card__meta"></div>
            <div class="venue-card__address"></div>
          </div>
          <div class="venue-card__header-actions">
            <button class="venue-card__favourite" type="button" aria-label="Toggle favourite" aria-pressed="false">♡</button>
            <button class="venue-card__close" type="button" aria-label="Close details">×</button>
          </div>
        </div>
        <div class="venue-card__photo-strip hidden" aria-label="Venue photos"></div>
        <div class="venue-card__section-title">Current weather</div>
        <div class="venue-card__badges">
          <span class="chip chip-sun"><span class="chip-emoji">☀️</span><span class="chip-label">Full sun</span></span>
          <span class="chip chip-open"></span>
        </div>
        <div class="venue-card__attr-icons hidden" aria-label="Venue highlights"></div>
        <div class="venue-card__hours hidden"></div>
        <div class="venue-card__hours-next hidden"></div>
        <div class="venue-card__note"></div>
        <div class="venue-card__section-title">Outdoor area rating</div>
        <div class="venue-card__rating-row">
          <div class="venue-card__rating-summary venue-card__rating-placeholder">Rating coming soon</div>
          <button class="venue-card__fab-item venue-card__rate-btn" type="button" data-action="rate">Rate outdoor area</button>
        </div>
        <div class="venue-card__actions">
          <!-- Wishlist toggle removed from the UI; backend save/wishlist logic is kept intact so it can be re-enabled. -->
          <!-- Experiment card_actions_v1 (js/card-actions-core.js) renders the action section here. -->
          <div class="venue-card__sca hidden"></div>
          <!-- Fallback buttons: only shown if js/card-actions-core.js didn't load. -->
          <a class="action cta cta--directions" target="_blank" rel="noopener" data-action="directions">Get Directions</a>
          <a class="action cta cta--uber" target="_blank" rel="noopener" data-action="uber">Book an Uber</a>
          <a class="action muted venue-card__website" target="_blank" rel="noopener" data-action="website">Website</a>
        </div>
        <div class="venue-card__fab" aria-haspopup="true">
          <button class="venue-card__fab-toggle" type="button" aria-label="More actions" aria-expanded="false">+</button>
          <div class="venue-card__fab-menu" role="menu">
            <button class="venue-card__fab-item venue-card__rate-btn" type="button" data-action="rate">Rate</button>
            <button class="venue-card__fab-item" type="button" data-action="add-images">Add images</button>
          </div>
        </div>
        <input class="venue-card__file-input" type="file" accept="image/*" capture="environment" multiple hidden>
        <div class="venue-card__upload-hint hidden" role="status">
          <span class="venue-card__upload-text"></span>
          <button class="venue-card__upload-dismiss" type="button" aria-label="Dismiss photo tip">×</button>
        </div>
      </div>`;
    stripLegacyRating(container);
    document.body.appendChild(container);
    const closeBtn=container.querySelector(".venue-card__close");
    const favouriteBtn=container.querySelector(".venue-card__favourite");
    const saveBtn=container.querySelector(".venue-card__save-toggle");
    closeBtn.addEventListener("click",()=>hideVenueCard());
    if(favouriteBtn){
      favouriteBtn.addEventListener("click",(event)=>{
        event.stopPropagation();
        const venue=detailCard?.currentVenue;
        if(!venue) return;
        if(isFavourite(venue.id)){
          if(removeFavourite(venue.id)) showAppToast("Removed from favourites");
        } else {
          if(addFavourite(venue)) showAppToast("Saved to favourites");
        }
      });
    }
    if(saveBtn){
      saveBtn.addEventListener("click",(event)=>{
        event.stopPropagation();
        const venue=detailCard?.currentVenue;
        const placeId=normalizePlaceId(venue);
        if(!venue||!placeId) return;
        if(toggleSave(venue)){
          updateVenueCardSaveButton(placeId);
          showAppToast(isSaved(placeId)?"Added to Wishlist":"Removed from Wishlist");
        }
      });
    }
    const fabToggle=container.querySelector(".venue-card__fab-toggle");
    const fabMenu=container.querySelector(".venue-card__fab-menu");
    const addImagesButton=container.querySelector('[data-action="add-images"]');
    const fileInput=container.querySelector(".venue-card__file-input");
    const uploadHint=container.querySelector(".venue-card__upload-hint");
    const uploadHintText=container.querySelector(".venue-card__upload-text");
    const uploadDismiss=container.querySelector(".venue-card__upload-dismiss");
    const rateButtons=Array.from(container.querySelectorAll(".venue-card__rate-btn"));
    const setFabOpen=(isOpen)=>{
      container.classList.toggle("fab-open",!!isOpen);
      if(fabMenu) fabMenu.classList.toggle("show",!!isOpen);
      if(fabToggle){
        fabToggle.setAttribute("aria-expanded",isOpen?"true":"false");
        fabToggle.textContent=isOpen?"×":"+";
        fabToggle.setAttribute("aria-label",isOpen?"Close actions":"More actions");
      }
    };
    if(fabToggle){
      fabToggle.addEventListener("click",(event)=>{
        event.stopPropagation();
        setFabOpen(!container.classList.contains("fab-open"));
      });
    }
    document.addEventListener("click",(event)=>{
      if(!container.contains(event.target)) setFabOpen(false);
    });
    if(fabMenu){
      fabMenu.addEventListener("click",(event)=>event.stopPropagation());
    }
    setFabOpen(false);
    if(addImagesButton&&fileInput){
      addImagesButton.addEventListener("click",(event)=>{
        event.stopPropagation();
        if(uploadHint&&uploadHintText){
          uploadHintText.textContent="Choose or take photos of this venue. Your device may ask for camera or photo permissions.";
          uploadHint.classList.remove("hidden");
        }
        fileInput.value="";
        fileInput.click();
        setFabOpen(false);
      });
      fileInput.addEventListener("change",()=>{
        const count=fileInput.files?fileInput.files.length:0;
        if(!uploadHint||!uploadHintText) return;
        if(count>0){
          uploadHintText.textContent=count===1?"1 photo selected. Thanks for sharing!":`${count} photos selected. Thanks for sharing!`;
          uploadHint.classList.remove("hidden");
        } else {
          uploadHintText.textContent="";
          uploadHint.classList.add("hidden");
        }
      });
    }
    const hideUploadHint=()=>{
      if(!uploadHint||!uploadHintText) return;
      uploadHintText.textContent="";
      uploadHint.classList.add("hidden");
    };
    if(uploadDismiss){
      uploadDismiss.addEventListener("click",(event)=>{
        event.stopPropagation();
        hideUploadHint();
      });
    }
    hideUploadHint();
    detailCard={
      container,
      nameEl:container.querySelector(".venue-card__name"),
      distanceEl:container.querySelector(".venue-card__distance"),
      metaEl:container.querySelector(".venue-card__meta"),
      addressEl:container.querySelector(".venue-card__address"),
      actionsEl:container.querySelector(".venue-card__actions"),
      ctaState:{ primary:null, distanceKm:null },
      openChip:container.querySelector(".chip-open"),
      attrIconsEl:container.querySelector(".venue-card__attr-icons"),
      hoursEl:container.querySelector(".venue-card__hours"),
      hoursNextEl:container.querySelector(".venue-card__hours-next"),
      sunChip:container.querySelector(".chip-sun"),
      weatherLabel:container.querySelector(".venue-card__section-title"),
      noteEl:container.querySelector(".venue-card__note"),
      favouriteButton:favouriteBtn,
      saveButton:saveBtn,
      photoStripEl:container.querySelector(".venue-card__photo-strip"),
      ratingDisplay:container.querySelector(".rating-display"),
      rateButton:rateButtons[0]||null,
      rateButtons,
      fabToggle,
      fabMenu,
      addImagesButton,
      fileInput,
      uploadHint,
      uploadHintText,
      uploadDismiss,
      hideUploadHint,
      setFabOpen,
      currentVenue:null,
      actions:{
        directions:container.querySelector('[data-action="directions"]'),
        uber:container.querySelector('[data-action="uber"]'),
        website:container.querySelector('[data-action="website"]')
      }
    };
    if(detailCard.actions.directions){
      detailCard.actions.directions.addEventListener("click",()=>{
        if(detailCard.currentVenue) trackVenueAction("directions",detailCard.currentVenue);
      });
    }
    if(detailCard.actions.uber){
      detailCard.actions.uber.addEventListener("click",()=>{
        if(detailCard.currentVenue) trackVenueAction("uber",detailCard.currentVenue);
      });
    }
    detailCard.scaEl=container.querySelector(".venue-card__sca");
    if(detailCard.scaEl){
      // One listener for the experiment's action section (rows/button variants).
      detailCard.scaEl.addEventListener("click",(event)=>{
        const venue=detailCard.currentVenue;
        if(!venue) return;
        const target=event.target instanceof Element ? event.target : null;
        if(!target) return;
        const actionEl=target.closest("[data-sca-action]");
        if(actionEl){
          trackVenueAction(actionEl.getAttribute("data-sca-action"),venue,{
            slot:actionEl.getAttribute("data-sca-slot"),
            primary:actionEl.getAttribute("data-sca-primary")==="1"
          });
          return;
        }
        // The trip line does nothing; this tells us whether people mistake it for a button.
        if(target.closest("[data-sca-trip]")){
          trackEvent("trip_line_tapped",{
            venue_id:String(venue.id||""),
            ...getCardExpMeta(detailCard,venue)
          });
        }
      });
    }
    if(detailCard.actions.website){
      detailCard.actions.website.addEventListener("click",()=>{
        if(detailCard.currentVenue) trackVenueAction("website",detailCard.currentVenue);
      });
    }
    return detailCard;
  }
  function ensureImageViewerModal(){
    if(imageViewerModal) return imageViewerModal;
    const container=document.createElement("div");
    container.className="image-viewer hidden";
    container.innerHTML=`
      <div class="image-viewer__backdrop" data-close="true"></div>
      <div class="image-viewer__card" role="dialog" aria-modal="true" aria-label="Venue photos viewer">
        <button class="image-viewer__close" type="button" aria-label="Close image viewer">×</button>
        <button class="image-viewer__arrow image-viewer__arrow--prev" type="button" aria-label="Previous photo">‹</button>
        <img class="image-viewer__image" alt="Venue photo" loading="lazy" decoding="async">
        <div class="image-viewer__placeholder hidden">Image unavailable</div>
        <button class="image-viewer__arrow image-viewer__arrow--next" type="button" aria-label="Next photo">›</button>
      </div>`;
    document.body.appendChild(container);
    const imageEl=container.querySelector(".image-viewer__image");
    const placeholderEl=container.querySelector(".image-viewer__placeholder");
    const prevBtn=container.querySelector(".image-viewer__arrow--prev");
    const nextBtn=container.querySelector(".image-viewer__arrow--next");
    let photos=[];
    let index=0;
    let placeId=null;
    let renderToken=0;
    let touchStartX=0;
    const render=async()=>{
      const total=photos.length;
      if(!total) return;
      const token=++renderToken;
      prevBtn.disabled=total<2;
      nextBtn.disabled=total<2;
      const current=photos[index]||photos[0];
      // Same width as the card hero, so opening the hero photo reuses its photoUri (no new
      // billed request). Other photos are only fetched when the user swipes to them.
      const url=await resolvePhotoSrc(current,{ width: PHOTO_DISPLAY_WIDTH, placeId, reason:"photo_viewer" });
      if(token!==renderToken) return;
      if(url){
        imageEl.src=url;
        imageEl.classList.remove("hidden");
        placeholderEl.classList.add("hidden");
      } else {
        imageEl.removeAttribute("src");
        imageEl.classList.add("hidden");
        placeholderEl.classList.remove("hidden");
      }
    };
    const close=()=>{
      container.classList.add("hidden");
      container.classList.remove("show");
      imageEl.removeAttribute("src");
    };
    const move=(delta)=>{
      if(photos.length<2) return;
      index=(index+delta+photos.length)%photos.length;
      render();
    };
    container.addEventListener("click",(event)=>{
      if(event.target.dataset.close==="true") close();
    });
    container.querySelector(".image-viewer__close").addEventListener("click",close);
    prevBtn.addEventListener("click",()=>move(-1));
    nextBtn.addEventListener("click",()=>move(1));
    imageEl.onerror=()=>{
      imageEl.classList.add("hidden");
      placeholderEl.classList.remove("hidden");
    };
    container.addEventListener("touchstart",(event)=>{ touchStartX=event.changedTouches?.[0]?.clientX||0; },{ passive:true });
    container.addEventListener("touchend",(event)=>{
      const endX=event.changedTouches?.[0]?.clientX||0;
      const diff=endX-touchStartX;
      if(Math.abs(diff)<35) return;
      move(diff>0?-1:1);
    },{ passive:true });
    const onKeyDown=(event)=>{
      if(container.classList.contains("hidden")) return;
      if(event.key==="Escape") close();
      if(event.key==="ArrowLeft") move(-1);
      if(event.key==="ArrowRight") move(1);
    };
    document.addEventListener("keydown",onKeyDown);
    imageViewerModal={ open(nextPhotos=[],initialIndex=0,{ placeId:nextPlaceId=null }={}){ photos=Array.isArray(nextPhotos)?nextPhotos:[]; placeId=nextPlaceId; index=Math.max(0,Math.min(initialIndex,photos.length-1)); if(!photos.length) return; render(); container.classList.remove("hidden"); container.classList.add("show"); }, close };
    return imageViewerModal;
  }
  function renderVenueThumbnails(card,venue){
    const strip=card?.photoStripEl;
    if(!strip) return;
    const cachedPhotos=venue?.id&&Array.isArray(venuePhotoCache?.[venue.id]?.photos)?venuePhotoCache[venue.id].photos:[];
    const photos=Array.isArray(venue?.photos)&&venue.photos.length?venue.photos:cachedPhotos;
    if(!photos.length){
      strip.innerHTML="";
      delete strip.dataset.heroKey;
      strip.classList.add("hidden");
      return;
    }
    // One hero photo per card (each photo load is billed). The rest load only if the user
    // opens the viewer and swipes to them.
    const hero=photos[0];
    const heroKey=`${venue?.id||""}|${photoSrcCacheKey(hero,PHOTO_DISPLAY_WIDTH)}|${photos.length}`;
    // The card re-renders when details arrive and on marker refreshes; keep the existing hero
    // rather than rebuilding it.
    if(strip.dataset.heroKey===heroKey&&strip.childElementCount){
      strip.classList.remove("hidden");
      return;
    }
    strip.dataset.heroKey=heroKey;
    strip.innerHTML="";
    strip.classList.add("venue-card__photo-strip--hero");
    const moreCount=photos.length-1;
    const button=document.createElement("button");
    button.type="button";
    button.className="venue-thumb venue-thumb--hero";
    button.setAttribute("aria-label",photos.length>1?`Open photos (${photos.length})`:"Open photo");
    const img=document.createElement("img");
    img.className="venue-thumb__img";
    img.decoding="async";
    img.alt=`${venue?.name||"Venue"} photo`;
    img.onerror=()=>button.classList.add("is-fallback");
    button.appendChild(img);
    if(moreCount>0){
      const overlay=document.createElement("span");
      overlay.className="venue-thumb__more";
      overlay.textContent=`+${moreCount}`;
      button.appendChild(overlay);
    }
    button.addEventListener("click",()=>ensureImageViewerModal().open(photos,0,{ placeId: venue?.id||null }));
    strip.appendChild(button);
    strip.classList.remove("hidden");
    resolvePhotoSrc(hero,{ width: PHOTO_DISPLAY_WIDTH, placeId: venue?.id||null, reason:"card_open" }).then(url=>{
      if(strip.dataset.heroKey!==heroKey) return;
      if(url) img.src=url;
      else button.classList.add("is-fallback");
    });
  }

  function hideVenueCard(){
    if(!detailCard) return;
    if(detailCard.setFabOpen) detailCard.setFabOpen(false);
    if(detailCard.hideUploadHint) detailCard.hideUploadHint();
    detailCard.container.classList.add("hidden");
    detailCard.container.classList.remove("show");
    detailCard.container.removeAttribute("data-venue-id");
    openVenueId=null;
    restoreSunsOutTrayAfterCard();
  }
  function applyToneClass(el,tone){
    if(!el) return;
    el.classList.remove("chip-good","chip-warn","chip-info","chip-muted");
    if(tone==="good") el.classList.add("chip-good");
    else if(tone==="warn") el.classList.add("chip-warn");
    else if(tone==="info") el.classList.add("chip-info");
    else el.classList.add("chip-muted");
  }
  // One main button based on distance (js/venue-cta-core.js): under 2 km Directions
  // ("Walk · 12 min") is main and Uber a small link; 2 km+ the other way round;
  // no location keeps the two equal buttons. Hrefs are set by the caller and untouched.
  function applyVenueCardCta(card,cta){
    const directions=card.actions.directions;
    const uber=card.actions.uber;
    if(!directions||!uber) return;
    const primary=cta&&cta.primary;
    [directions,uber].forEach(el=>el.classList.remove("cta--primary","cta--link"));
    if(primary==="directions"){
      directions.classList.add("cta--primary");
      directions.textContent=cta.buttonLabel||`Walk · ~${cta.walkMin} min`;
      uber.classList.add("cta--link");
      uber.textContent="Book an Uber";
    } else if(primary==="uber"){
      uber.classList.add("cta--primary");
      uber.textContent="Book an Uber";
      directions.classList.add("cta--link");
      directions.textContent="Get directions";
    } else {
      directions.textContent="Get Directions";
      uber.textContent="Book an Uber";
    }
    // Main button first in the DOM so visual and focus order match.
    const actionsEl=card.actionsEl||directions.parentNode;
    if(actionsEl){
      const [first,second]=primary==="uber" ? [uber,directions] : [directions,uber];
      actionsEl.insertBefore(second,actionsEl.firstChild);
      actionsEl.insertBefore(first,second);
    }
    card.container.dataset.cta=primary||"equal";
    card.ctaState={ primary:primary||null, distanceKm:cta&&Number.isFinite(cta.distanceKm)?cta.distanceKm:null };
  }
  // Experiment card_actions_v1: render the assigned variant (rows/button) for the
  // close-by / further-away / no-location mode. Uses the same close-by rule
  // (cta.primary), walk minutes, distance and hrefs as before; only the
  // presentation differs. Falls back to applyVenueCardCta if the module is missing.
  function renderVenueCardActions(card,cta,placeLabel){
    const exp=window.SunnyCardActions;
    const directions=card.actions.directions;
    const uber=card.actions.uber;
    if(!exp||typeof exp.render!=="function"||!card.scaEl||!directions||!uber){
      if(card.scaEl) card.scaEl.classList.add("hidden");
      card.container.classList.remove("venue-card--sca");
      applyVenueCardCta(card,cta);
      return;
    }
    const mode=exp.modeFromCta(cta);
    const variant=exp.getAssignment().variant;
    card.scaEl.innerHTML=exp.render({
      variant,
      mode,
      walkMin:cta&&cta.walkMin,
      distanceKm:cta&&cta.distanceKm,
      placeLabel,
      directionsUrl:directions.getAttribute("href")||"",
      uberUrl:uber.getAttribute("href")||""
    });
    card.scaEl.classList.remove("hidden");
    card.container.classList.add("venue-card--sca");
    card.container.dataset.cta=cta&&cta.primary||"equal";
    card.ctaState={
      primary:cta&&cta.primary||null,
      distanceKm:cta&&Number.isFinite(cta.distanceKm)?cta.distanceKm:null,
      mode
    };
  }
  function showVenueCard(v){
    if(isGloballyExcludedVenue(v)){
      hideVenueCard();
      return;
    }
    const card=ensureDetailCard();
    hideSearchCard();
    hideSunsOutTrayForCard();
    const cta=getVenueCtaFor(v);
    trackVenueCardOpened(card,v,cta);
    openVenueId=v.id;
    card.currentVenue=v;
    // User explicitly opened this venue — trigger qualification enrichment unconditionally
    // (enrichPlaceQualification is cache-first so repeated taps are cheap).
    // This must run here, not in fetchVenueDetails, because fetchVenueDetails has an
    // early-return guard for already-rendered venues.
    enrichPlaceQualification(
      v.id,"user_initiated","venue_card_opened",venueScoreCache.get(v.id)||{}
    ).catch(()=>{});
    fetchVenueDetails(v);
    renderVenueAttrIcons(card,v.id);
    if(card.setFabOpen) card.setFabOpen(false);
    const tags=v.tags||{};
    const kind=v.primaryCategory||toTitle(tags.amenity||tags.tourism||"");
    const address=v.address||formatAddress(tags);
    const hasValidCoords=Number.isFinite(v.lat)&&Number.isFinite(v.lng);
    const sun=hasValidCoords?sunBadge(v.lat,v.lng):null;
    const open=resolveOpenStatus(v);
    const website=(tags.website||tags.contact_website||tags.url)?String(tags.website||tags.contact_website||tags.url).replace(/^http:\/\//,'https://'):null;

    card.container.dataset.venueId=v.id;
    card.nameEl.textContent=v.name||"Outdoor venue";
    updateVenueCardFavouriteButton(v.id);
    updateVenueCardSaveButton(v);
    if(card.distanceEl){
      card.distanceEl.textContent=cta.line||"";
      card.distanceEl.classList.toggle("hidden",!cta.line);
    }
    card.metaEl.textContent=kind||"";
    if(address){
      card.addressEl.textContent=address;
      card.addressEl.classList.remove("hidden");
    } else {
      card.addressEl.textContent="";
      card.addressEl.classList.add("hidden");
    }

    const initialWeatherLabel=formatCurrentWeatherChipLabel(sun?.label,null);
    if(initialWeatherLabel){
      card.sunChip.querySelector(".chip-emoji").textContent=(sun&&sun.icon)||"☀️";
      card.sunChip.querySelector(".chip-label").textContent=initialWeatherLabel;
      card.sunChip.classList.remove("hidden");
      card.sunChip.style.display="inline-flex";
    } else {
      card.sunChip.classList.add("hidden");
      card.sunChip.style.display="none";
    }
    if(hasValidCoords) populateCombinedWeatherChip(card.sunChip,v.lat,v.lng,sun);
    window.SunnySunUI?.renderCard?.(card.container,v);

    // "Unknown" means hours data isn't available yet (regularOpeningHours no longer
    // returned by search — it arrives via fetchVenueDetails). Hide rather than show
    // "Unknown" so the card looks clean while hours load in.
    if(!open.status||open.status==="Unknown"){
      card.openChip.textContent="";
      card.openChip.classList.add("hidden");
      card.openChip.style.display="none";
      applyToneClass(card.openChip,"muted");
    } else {
      card.openChip.textContent=open.status;
      card.openChip.classList.remove("hidden");
      card.openChip.style.display="inline-flex";
      applyToneClass(card.openChip,open.tone);
    }

    if(card.hoursEl){
      card.hoursEl.textContent="";
      card.hoursEl.classList.add("hidden");
    }
    if(card.hoursNextEl){
      card.hoursNextEl.textContent="";
      card.hoursNextEl.classList.add("hidden");
    }

    const outdoorHint=hasOutdoorHints(tags);
    if(outdoorHint){
      card.noteEl.textContent="Marked with outdoor seating hints on the map.";
      card.noteEl.classList.remove("hidden");
    } else {
      card.noteEl.textContent="";
      card.noteEl.classList.add("hidden");
    }

    renderVenueThumbnails(card,v);

    card.actions.directions.href=`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${v.lat},${v.lng}`)}`;
    card.actions.uber.href=`https://m.uber.com/ul/?action=setPickup&dropoff[latitude]=${v.lat}&dropoff[longitude]=${v.lng}&dropoff[nickname]=${encodeURIComponent(v.name)}`;
    renderVenueCardActions(card,cta,kind);
    if(website){
      card.actions.website.classList.remove("hidden");
      card.actions.website.href=website;
    } else {
      card.actions.website.classList.add("hidden");
    }

    if(card.rateButtons&&card.rateButtons.length){
      card.rateButtons.forEach(btn=>{
        btn.onclick=(event)=>{
          event.stopPropagation();
          if(card.currentVenue) openRatingCard(card.currentVenue);
          if(card.setFabOpen) card.setFabOpen(false);
        };
      });
    }
    if(card.uploadHint){
      if(card.hideUploadHint) card.hideUploadHint();
      else card.uploadHint.classList.add("hidden");
    }
    renderVenueRatingSummary(v.id);

    card.container.classList.remove("hidden");
    card.container.classList.add("show");
  }

  function showVenueCount(count){
    if(!map) return;
    if(!venueCountToast){
      venueCountToast=document.createElement("div");
      venueCountToast.id="venue-count-toast";
      Object.assign(venueCountToast.style,{
        position:"absolute",
        top:"16px",
        left:"50%",
        transform:"translateX(-50%)",
        zIndex:"1000",
        background:"#111",
        color:"#fff",
        padding:"8px 14px",
        borderRadius:"999px",
        fontWeight:"700",
        fontSize:"14px",
        boxShadow:"0 10px 25px rgba(15,23,42,0.25)",
        opacity:"0",
        transition:"opacity 150ms ease",
        pointerEvents:"none"
      });
      map.getDiv().appendChild(venueCountToast);
    }
    venueCountToast.textContent=count===0?"No venues in view":count===1?"1 venue in view":`${count} venues in view`;
    venueCountToast.style.opacity="1";
    if(venueCountTimer) clearTimeout(venueCountTimer);
    venueCountTimer=setTimeout(()=>{
      if(venueCountToast){
        venueCountToast.style.opacity="0";
      }
    },3000);
  }


  function applyMarkerVisibility(visibleMarkers){
    const shouldCluster=visibleMarkers.length>CLUSTER_THRESHOLD && !!getMarkerClustererClass();
    if(shouldCluster){
      const clusterer=ensureMarkerClusterer();
      if(clusterer){
        clusterer.clearMarkers();
        clusterer.addMarkers(visibleMarkers);
      }
      return;
    }
    if(markerClusterer) clearMarkerClusterer();
    visibleMarkers.forEach((marker)=>{
      marker.setMap(map);
      marker.setVisible(true);
    });
  }

  function processMarkerBatch(items,handleItem,onDone){
    if(!Array.isArray(items)||!items.length){
      onDone();
      return;
    }
    let index=0;
    const step=()=>{
      const end=Math.min(index+MARKER_BATCH_SIZE,items.length);
      for(;index<end;index++) handleItem(items[index]);
      if(index<items.length){
        requestAnimationFrame(step);
      } else {
        onDone();
      }
    };
    requestAnimationFrame(step);
  }

  // ── "Hot Spots" tray ──────────────────────────────────────────────────────
  // A horizontal shelf of the sunniest venues currently in view. Built entirely
  // from data already in hand (photos, sun position, open status, distance) plus a
  // single cached Supabase aggregate for the "looked today" badge — no extra
  // Google Places calls, so it adds no API cost.
  const SUNSOUT_MAX_CARDS = 6;
  const SUNSOUT_MIN_VENUES = 3; // hide the shelf entirely unless the user's area has at least this many venues
  const SUNSOUT_STATS_TTL_MS = 5 * 60 * 1000;
  const SUNSOUT_VIEW_THRESHOLD = 10; // only surface a real view count above this
  let sunsOutTray = null;
  let sunsOutTrackEl = null;
  let sunsOutRenderTimer = null;
  let sunsOutStats = { map: new Map(), fetchedAt: 0, loading: false };
  let sunsOutHiddenForCard = false;
  // The shelf behaves like a draggable bottom sheet (cf. Google Maps "Local vibe"):
  // it opens only as a peek — just the header — and the user drags it up to reveal the
  // cards, or down to dismiss it.
  let sunsOutState = "hidden";    // "hidden" | "peek" | "expanded"
  let sunsOutPrevState = "peek";  // visible state to restore after a venue card closes
  let sunsOutDrag = null;
  let sunsOutResizeBound = false;

  function sunsOutEscape(value){
    return String(value==null?"":value).replace(/[&<>"']/g,ch=>(
      { "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[ch]
    ));
  }

  // ── Bottom-sheet position model ───────────────────────────────────────────
  // We drive the sheet purely with an inline translateY in pixels so dragging and the
  // three resting states (expanded / peek / hidden) share one coordinate system.
  function sunsOutHeadHeight(){
    const head = sunsOutTray && sunsOutTray.querySelector(".sunsout-tray__head");
    return head ? head.offsetHeight : 46;
  }
  // How far to push the sheet down so only the header peeks above the fold.
  function sunsOutPeekOffset(){
    if(!sunsOutTray) return 0;
    return Math.max(0, sunsOutTray.offsetHeight - sunsOutHeadHeight());
  }
  function sunsOutHiddenOffset(){
    return sunsOutTray ? sunsOutTray.offsetHeight + 24 : 0;
  }
  function sunsOutOffsetForState(state){
    if(state === "expanded") return 0;
    if(state === "peek") return sunsOutPeekOffset();
    return sunsOutHiddenOffset();
  }
  function applySunsOutTransform(px, { animate=true }={}){
    if(!sunsOutTray) return;
    sunsOutTray.style.transition = animate ? "transform .24s cubic-bezier(.22,.61,.36,1)" : "none";
    sunsOutTray.style.transform = `translateY(${Math.round(px)}px)`;
  }
  // Publish the visible height (and a body flag) so the floating bottom controls —
  // favourites FAB, crawl controls, locate button — lift above the shelf as it moves.
  function publishSunsOutHeight(px){
    if(!sunsOutTray) return;
    const visible = Math.max(0, sunsOutTray.offsetHeight - Math.max(0, px));
    document.documentElement.style.setProperty("--sunsout-h", visible + "px");
  }
  // Fire a Hot Spots shelf event to both Supabase and GA4 (via trackEvent).
  function trackHotSpots(eventName, params={}){
    trackEvent(eventName, { ...params, provider: MAP_PROVIDER });
  }
  function setSunsOutState(state, { animate=true, track=true }={}){
    if(!sunsOutTray) return;
    const prevState = sunsOutState;
    if(state !== "hidden") sunsOutPrevState = state;
    sunsOutState = state;
    sunsOutTray.dataset.state = state;
    sunsOutTray.classList.toggle("hidden", state === "hidden");
    const px = sunsOutOffsetForState(state);
    applySunsOutTransform(px, { animate });
    publishSunsOutHeight(px);
    document.body.classList.toggle("sunsout-open", state !== "hidden");
    // Only count genuine, user-driven transitions in/out of the expanded state.
    if(track && state !== prevState){
      if(state === "expanded") trackHotSpots("hotspots_shelf_expanded", { from_state: prevState });
      else if(prevState === "expanded") trackHotSpots("hotspots_shelf_collapsed", { to_state: state });
    }
  }

  // ── Drag handling ─────────────────────────────────────────────────────────
  function beginSunsOutDrag(e){
    if(!sunsOutTray) return;
    if(e.target.closest(".sunsout-tray__close")) return; // let the close button work
    const startPx = sunsOutOffsetForState(sunsOutState);
    sunsOutDrag = { startY: e.clientY, startPx, curPx: startPx, lastY: e.clientY,
      lastT: performance.now(), vy: 0, moved: false, pointerId: e.pointerId, captureEl: e.currentTarget };
    // Capture on the head (the element these listeners live on) so moves keep firing
    // here even when the pointer leaves the shelf mid-drag.
    try{ e.currentTarget.setPointerCapture(e.pointerId); }catch{}
    applySunsOutTransform(startPx, { animate: false });
  }
  function moveSunsOutDrag(e){
    if(!sunsOutDrag) return;
    const dy = e.clientY - sunsOutDrag.startY;
    let px = sunsOutDrag.startPx + dy;
    const max = sunsOutHiddenOffset();
    if(px < 0) px = px / 3;          // light rubber-band past the fully-expanded edge
    if(px > max) px = max;
    if(Math.abs(dy) > 4) sunsOutDrag.moved = true;
    const now = performance.now();
    const dt = now - sunsOutDrag.lastT;
    if(dt > 0) sunsOutDrag.vy = (e.clientY - sunsOutDrag.lastY) / dt; // px/ms, +down
    sunsOutDrag.lastY = e.clientY;
    sunsOutDrag.lastT = now;
    sunsOutDrag.curPx = px;
    applySunsOutTransform(px, { animate: false });
    publishSunsOutHeight(px);
    e.preventDefault();
  }
  function endSunsOutDrag(){
    if(!sunsOutDrag) return;
    const drag = sunsOutDrag;
    sunsOutDrag = null;
    try{ drag.captureEl.releasePointerCapture(drag.pointerId); }catch{}
    if(!drag.moved){
      // A tap on the header toggles between peek and expanded.
      setSunsOutState(sunsOutState === "expanded" ? "peek" : "expanded");
      return;
    }
    const peek = sunsOutPeekOffset();
    const hidden = sunsOutHiddenOffset();
    let next;
    if(drag.vy < -0.35){                       // flung up
      next = "expanded";
    } else if(drag.vy > 0.5){                   // flung down
      next = sunsOutState === "expanded" ? "peek" : "hidden";
    } else if(drag.curPx < peek * 0.5){         // settle to nearest resting point
      next = "expanded";
    } else if(drag.curPx < peek + (hidden - peek) * 0.5){
      next = "peek";
    } else {
      next = "hidden";
    }
    if(next === "hidden") sunsOutHiddenForCard = false; // user-dismissed; reappears on next map move
    setSunsOutState(next);
  }

  // One cached Supabase aggregate (free; no Google cost) → place_id ⇒ card opens in 24h.
  async function loadSunsOutStats(){
    const fresh = sunsOutStats.fetchedAt && (Date.now() - sunsOutStats.fetchedAt < SUNSOUT_STATS_TTL_MS);
    if(fresh || sunsOutStats.loading) return sunsOutStats.map;
    const sb = getVenueDetailsSupabase();
    if(!sb) return sunsOutStats.map;
    sunsOutStats.loading = true;
    try{
      const { data } = await sb.rpc("get_homepage_stats");
      const next = new Map();
      const rows = Array.isArray(data?.top_venues) ? data.top_venues : [];
      rows.forEach(row=>{
        const id = row && (row.place_id || row.placeId);
        const opens = Number(row && row.card_opens);
        if(id && Number.isFinite(opens)) next.set(String(id), opens);
      });
      sunsOutStats = { map: next, fetchedAt: Date.now(), loading: false };
    }catch{
      sunsOutStats.loading = false; // keep any prior map; retry next TTL window
    }
    return sunsOutStats.map;
  }

  // Venue search results carry no photos (PLACE_SEARCH_FIELDS omits them to stay cheap),
  // so the shelf cards would otherwise be photoless. Hydrate them from the free Supabase
  // `venue_details` cache — populated whenever anyone opens a venue — with no Google call.
  async function loadSunsOutPhotos(venues){
    const sb = getVenueDetailsSupabase();
    if(!sb) return false;
    const ids = [];
    (venues || []).forEach(v=>{
      const id = v && v.id;
      if(!id) return;
      const cached = venuePhotoCache[id];
      const hasCache = cached && Array.isArray(cached.photos) && cached.photos.length;
      const hasOwn = Array.isArray(v.photos) && v.photos.length;
      if(!hasCache && !hasOwn) ids.push(id);
    });
    if(!ids.length) return false;
    try{
      const { data } = await sb.from("venue_details").select("place_id,photos").in("place_id", ids);
      if(!Array.isArray(data) || !data.length) return false;
      let added = false;
      data.forEach(row=>{
        const id = row && row.place_id;
        if(!id) return;
        const photos = deserializePhotosFromCache(row.photos);
        if(!photos.length) return;
        const pick = selectPlacePhoto({ place_id: id }, photos.map(p=>p.source));
        if(pick.selectedIndex < 0) return;
        venuePhotoCache[id] = { photos, selectedIndex: pick.selectedIndex, strategy: pick.strategy, photosCount: photos.length };
        added = true;
      });
      if(added) saveLocal(VENUE_PHOTO_CACHE_KEY, venuePhotoCache);
      return added;
    }catch{
      return false;
    }
  }

  // Badge priority: real "looked today" count → trending → generic on-brand pick.
  function sunsOutHotBadge(venueId){
    const opens = sunsOutStats.map.get(String(venueId)) || 0;
    if(opens > SUNSOUT_VIEW_THRESHOLD) return { text:`👀 ${opens} looked today`, kind:"views" };
    if(opens > 0) return { text:"🔥 Trending", kind:"trending" };
    return { text:"☀️ Sunny pick", kind:"pick" };
  }

  function sunsOutCardPhotoUrl(venue){
    const data = resolvePlacePhotoData(venue, { width: 480, mode: "thumbnail" });
    if(data && data.url) return data.url;
    return Array.isArray(venue?.photos) && venue.photos.length ? (getThumbnailUrl(venue.photos[0], 480) || "") : "";
  }

  function ensureSunsOutTray(){
    if(sunsOutTray) return sunsOutTray;
    const el = document.createElement("section");
    el.id = "sunsout-tray";
    el.className = "sunsout-tray hidden";
    el.dataset.state = "hidden";
    el.setAttribute("aria-label", "Hot Spots — sunniest venues in view");
    el.innerHTML = `
      <div class="sunsout-tray__head" role="button" tabindex="0"
           aria-label="Drag to reveal or hide the Hot Spots shelf">
        <span class="sunsout-tray__grabber" aria-hidden="true"></span>
        <div class="sunsout-tray__bar">
          <span class="sunsout-tray__title">🔥 Hot Spots</span>
          <button class="sunsout-tray__close" type="button" aria-label="Hide Hot Spots shelf">×</button>
        </div>
      </div>
      <div class="sunsout-tray__track" role="list"></div>`;
    document.body.appendChild(el);
    sunsOutTrackEl = el.querySelector(".sunsout-tray__track");
    sunsOutTray = el;
    el.querySelector(".sunsout-tray__close").addEventListener("click", (ev)=>{
      ev.stopPropagation();
      sunsOutHiddenForCard = false; // user-dismissed; reappears on the next map move
      setSunsOutState("hidden");
    });
    const head = el.querySelector(".sunsout-tray__head");
    head.addEventListener("pointerdown", beginSunsOutDrag);
    head.addEventListener("pointermove", moveSunsOutDrag);
    head.addEventListener("pointerup", endSunsOutDrag);
    head.addEventListener("pointercancel", endSunsOutDrag);
    // Keyboard affordance: Enter/Space toggles between peek and expanded.
    head.addEventListener("keydown", (ev)=>{
      if(ev.key === "Enter" || ev.key === " "){
        ev.preventDefault();
        setSunsOutState(sunsOutState === "expanded" ? "peek" : "expanded");
      }
    });
    if(!sunsOutResizeBound){
      sunsOutResizeBound = true;
      window.addEventListener("resize", ()=>{
        if(sunsOutState !== "hidden" && !sunsOutDrag) setSunsOutState(sunsOutState, { animate: false });
      });
    }
    return el;
  }

  function openSunsOutVenue(venue){
    if(!venue) return;
    const tilePayload = { venue_id: String(venue.id || ""), venue_name: venue.name || "" };
    const distanceMeters = getVenueDistanceMeters(venue);
    if(Number.isFinite(distanceMeters)) tilePayload.distance_m = distanceMeters;
    trackHotSpots("hotspots_venue_clicked", tilePayload);
    openVenueId = venue.id;
    if(map && Number.isFinite(venue.lat) && Number.isFinite(venue.lng)){
      map.panTo({ lat: venue.lat, lng: venue.lng });
    }
    showVenueCard(venue);
  }

  // The sunniest venues currently in view, capped at SUNSOUT_MAX_CARDS.
  function pickSunsOutVenues(venues){
    return (Array.isArray(venues) ? venues : [])
      .filter(v => v && !isGloballyExcludedVenue(v) && Number.isFinite(v.lat) && Number.isFinite(v.lng))
      .map(v => ({ v, score: getSunScore(v, new Date()) }))
      .filter(item => Number.isFinite(item.score))
      .sort((a,b)=> b.score - a.score)
      .slice(0, SUNSOUT_MAX_CARDS);
  }

  function renderSunsOutTray(venues){
    if(openVenueId) return; // the detail card owns the bottom of the screen
    const list = pickSunsOutVenues(venues);
    const tray = ensureSunsOutTray();
    // Not enough venues in the user's area to be worth a shelf → stay hidden.
    if(list.length < SUNSOUT_MIN_VENUES){
      setSunsOutState("hidden", { track: false });
      return;
    }
    sunsOutTrackEl.innerHTML = "";
    list.forEach(({ v })=>{
      const card = document.createElement("button");
      card.type = "button";
      card.className = "sunsout-card";
      card.setAttribute("role", "listitem");
      const sun = sunBadge(v.lat, v.lng);
      const open = resolveOpenStatus(v);
      const distM = getVenueDistanceMeters(v);
      const distText = Number.isFinite(distM) ? formatDistanceKm(distM/1000) : "";
      const hot = sunsOutHotBadge(v.id);
      const photoUrl = sunsOutCardPhotoUrl(v);
      // Open status is unreliable right now (reads "Unknown" everywhere) → omit it for now.
      const openStatus = open?.status && open.status !== "Unknown" ? open.status : "";
      const metaText = [openStatus, distText].filter(Boolean).join(" · ");
      const photoStyle = photoUrl ? ` style="background-image:url('${sunsOutEscape(photoUrl)}')"` : "";
      // No cached photo yet → keep the branded gradient but invite the tap that loads them.
      const ctaMarkup = photoUrl ? "" : `<span class="sunsout-card__cta">📷 Tap for photos</span>`;
      card.innerHTML = `
        <span class="sunsout-card__photo${photoUrl ? "" : " is-empty"}"${photoStyle}>
          <span class="sunsout-card__sun">${sun.icon} ${sunsOutEscape(sun.label)}</span>
          <span class="sunsout-card__hot sunsout-card__hot--${hot.kind}">${sunsOutEscape(hot.text)}</span>
          ${ctaMarkup}
        </span>
        <span class="sunsout-card__body">
          <span class="sunsout-card__name">${sunsOutEscape(v.name || "Outdoor venue")}</span>
          <span class="sunsout-card__meta${open?.tone==="good" ? " is-open" : ""}">${sunsOutEscape(metaText)}</span>
        </span>`;
      card.addEventListener("click", ()=> openSunsOutVenue(v));
      sunsOutTrackEl.appendChild(card);
    });
    sunsOutHiddenForCard = false;
    if(sunsOutState === "hidden"){
      // First reveal: park the sheet below the fold, then slide it up to a peek
      // (mostly hidden) so the motion reads as the shelf arriving from the bottom.
      applySunsOutTransform(sunsOutHiddenOffset(), { animate: false });
      void tray.offsetHeight; // force reflow so the next transform animates
      setSunsOutState("peek", { animate: true });
    } else {
      // Already visible: keep the user's resting state, just recompute offsets now
      // that the card heights are known.
      setSunsOutState(sunsOutState, { animate: false });
    }
  }

  function scheduleSunsOutTray(venues){
    if(!MAP_UI.hotSpotsTray) return;
    if(sunsOutRenderTimer) clearTimeout(sunsOutRenderTimer);
    const snapshot = Array.isArray(venues) ? venues.slice() : [];
    sunsOutRenderTimer = setTimeout(async ()=>{
      const top = pickSunsOutVenues(snapshot).map(item => item.v);
      // Both lookups are free (cached Supabase aggregates), so the shelf adds no
      // Google Places cost: stats power the "looked today" badge, photos fill the cards.
      await loadSunsOutStats();
      await loadSunsOutPhotos(top);
      renderSunsOutTray(snapshot);
    }, 150);
  }

  function hideSunsOutTrayForCard(){
    if(sunsOutTray && sunsOutState !== "hidden"){
      setSunsOutState("hidden", { track: false });
      sunsOutHiddenForCard = true;
    }
  }

  function restoreSunsOutTrayAfterCard(){
    if(sunsOutHiddenForCard && sunsOutTray && sunsOutTrackEl && sunsOutTrackEl.children.length){
      setSunsOutState(sunsOutPrevState || "peek", { track: false });
      sunsOutHiddenForCard = false;
    }
  }

  function renderMarkers({ perfStart=null, cacheStatus=null }={}){
    if(!map) return;
    if(isCrawlMode&&crawlState&&crawlState.venues&&crawlState.venues.length){
      clearMarkersLayer();
      if(sunsOutTray){ sunsOutHiddenForCard=false; setSunsOutState("hidden"); }
      return;
    }
    const renderToken=++pendingMarkerRenderToken;
    const reopenVenueId=openVenueId;
    let reopenVenue=null;
    isRenderingMarkers=true;
    const b=map.getBounds();
    if(!b){
      isRenderingMarkers=false;
      return;
    }
    const now=Date.now();
    const visibleVenues=[];
    Object.values(allVenues).forEach((v)=>{
      if(!v||typeof v.lat!=="number"||typeof v.lng!=="number") return;
      if(isGloballyExcludedVenue(v)) return;
      if(!b.contains(new google.maps.LatLng(v.lat,v.lng))) return;
      visibleVenues.push(v);
      markerLastSeenAt.set(v.id,now);
      if(reopenVenueId&&reopenVenueId===v.id) reopenVenue=v;
    });
    const visibleIds=new Set(visibleVenues.map((v)=>v.id));
    window.SunnySunUI?.onVenuesVisible?.(visibleVenues,map.getCenter()?.toJSON?.());

    // Fire venue_view for each venue newly entering the viewport.
    // Fires again if the venue scrolls off-screen and comes back.
    visibleVenues.forEach((v)=>{ if(!shownVenueIds.has(v.id)) trackEvent("venue_view",{ venue_id:String(v.id), venue_name:v.name||"" }); });
    shownVenueIds.forEach((id)=>{ if(!visibleIds.has(id)) shownVenueIds.delete(id); });
    visibleIds.forEach((id)=>shownVenueIds.add(id));

    // Reuse existing markers: hide off-screen markers immediately, and remove only after a stale grace window.
    markersById.forEach((marker,id)=>{
      if(visibleIds.has(id)) return;
      marker.setVisible(false);
      marker.setMap(null);
      const lastSeen=markerLastSeenAt.get(id)||0;
      if(now-lastSeen>MARKER_STALE_REMOVE_MS){
        markersById.delete(id);
        markerLastSeenAt.delete(id);
      }
    });

    const visibleMarkers=[];
    // Batch marker create/update work per frame to keep map interactions responsive.
    processMarkerBatch(visibleVenues,(v)=>{
      if(renderToken!==pendingMarkerRenderToken) return;
      let marker=markersById.get(v.id);
      if(!marker){
        marker=new google.maps.Marker({
          position:{ lat: v.lat, lng: v.lng },
          icon: markerIcon
        });
        marker.addListener("click",()=>{
          openVenueId=v.id;
          showVenueCard(v);
        });
        markersById.set(v.id,marker);
      } else {
        const pos=marker.getPosition();
        if(!pos||pos.lat()!==v.lat||pos.lng()!==v.lng){
          marker.setPosition({ lat: v.lat, lng: v.lng });
        }
        if(markerIcon&&marker.getIcon()!==markerIcon) marker.setIcon(markerIcon);
      }
      window.SunnySunUI?.decorateMarker?.(marker,v);
      marker.setVisible(true);
      visibleMarkers.push(marker);
    },()=>{
      if(renderToken!==pendingMarkerRenderToken){
        isRenderingMarkers=false;
        return;
      }
      applyMarkerVisibility(visibleMarkers);
      markersLayer=visibleMarkers;
      isRenderingMarkers=false;
      showVenueCount(visibleMarkers.length);
      scheduleSunsOutTray(visibleVenues);
      if(perfStart){
        perfLog("markers rendered",{ ms: Math.round(performance.now()-perfStart), count: visibleMarkers.length, cache: cacheStatus || "none" });
      } else if(cacheStatus){
        perfLog("markers rendered",{ count: visibleMarkers.length, cache: cacheStatus });
      }
      if(reopenVenue){
        showVenueCard(reopenVenue);
      } else if(reopenVenueId){
        hideVenueCard();
      }
    });
  }


  function createCrawlMarkerIcon(number){
    return {
      path: "M0-48c-9.9 0-18 8.1-18 18 0 13.5 18 30 18 30s18-16.5 18-30c0-9.9-8.1-18-18-18z",
      fillColor: "#ff6a00",
      fillOpacity: 1,
      strokeColor: "#ffffff",
      strokeWeight: 1.5,
      scale: 1,
      labelOrigin: new google.maps.Point(0,-28)
    };
  }

  function renderCrawlMarkers(){
    if(!map) return;
    ensureCrawlLayer();
    clearCrawlLayer();
    if(!isCrawlMode||!crawlState||!crawlState.venues||crawlState.venues.length===0) return;
    crawlState.venues.forEach((venue,index)=>{
      const marker=new google.maps.Marker({
        position:{ lat: venue.lat, lng: venue.lng },
        map,
        icon: createCrawlMarkerIcon(index+1),
        label: {
          text: String(index+1),
          color: "#ffffff",
          fontWeight: "700"
        }
      });
      marker.addListener("click",()=>{
        openCrawlCard(venue.id);
      });
      crawlLayer.push(marker);
    });
  }

  function ensureCrawlCard(){
    if(crawlCard) return crawlCard;
    const container=document.createElement("div");
    container.id="crawl-card";
    container.className="crawl-card hidden";
    container.innerHTML=`
      <div class="crawl-card__inner">
        <div class="crawl-card__handle"></div>
        <div class="crawl-card__header">
          <div>
            <div class="crawl-card__title"></div>
            <div class="crawl-card__subtitle"></div>
            <div class="crawl-card__address"></div>
          </div>
          <button class="crawl-card__close" type="button" aria-label="Close crawl venue">×</button>
        </div>
        <div class="crawl-card__section">
          <div class="crawl-card__section-title">Time slot</div>
          <div class="crawl-card__time-row">
            <span class="crawl-card__time-range"></span>
            <div class="crawl-card__time-controls">
              <button type="button" class="crawl-card__time-btn" data-action="decrease">−</button>
              <span class="crawl-card__time-length"></span>
              <button type="button" class="crawl-card__time-btn" data-action="increase">+</button>
            </div>
          </div>
        </div>
        <div class="crawl-card__section crawl-card__controls">
          <button type="button" class="crawl-card__remove-btn">− Remove venue</button>
          <label class="crawl-card__toggle">
            <input type="checkbox" class="crawl-card__toggle-input">
            <span class="crawl-card__toggle-track"></span>
            <span class="crawl-card__toggle-label">Remind me when it is time to move on</span>
          </label>
          <button type="button" class="crawl-card__continue hidden">
            <span>Keen to keep going? Add more places</span>
            <span class="crawl-card__continue-icon">+</span>
          </button>
          <div class="crawl-card__uber">
            <div class="crawl-card__uber-text"></div>
            <div class="crawl-card__uber-actions">
              <a class="crawl-card__uber-btn" target="_blank" rel="noopener">Book an Uber now</a>
              <a class="crawl-card__didi-btn" target="_blank" rel="noopener">Book a Didi now</a>
            </div>
          </div>
        </div>
      </div>`;
    document.body.appendChild(container);
    const closeBtn=container.querySelector(".crawl-card__close");
    closeBtn.addEventListener("click",hideCrawlCard);
    const removeBtn=container.querySelector(".crawl-card__remove-btn");
    const toggleInput=container.querySelector(".crawl-card__toggle-input");
    const continueBtn=container.querySelector(".crawl-card__continue");
    const timeButtons=Array.from(container.querySelectorAll(".crawl-card__time-btn"));
    removeBtn.addEventListener("click",()=>{
      if(!crawlState||!crawlCard.currentVenueId) return;
      const nextVenues=crawlState.venues.filter(v=>v.id!==crawlCard.currentVenueId);
      if(nextVenues.length===0){
        crawlState=null;
        isCrawlMode=false;
        renderCrawlMarkers();
        hideCrawlCard();
        updateCrawlList();
        hideCrawlControls();
        showCrawlFab();
        renderMarkers();
        return;
      }
      crawlState.venues=nextVenues.map((venue,index)=>({ ...venue, crawlIndex:index }));
      const pubBarCount=crawlState.venues.filter(v=>!v.crawlFallback).length;
      crawlState.pubBarCount=pubBarCount;
      crawlState.fallbackCount=crawlState.venues.length-pubBarCount;
      updateCrawlSchedule();
      renderCrawlMarkers();
      updateCrawlCard(crawlCard.currentVenueId);
      updateCrawlList();
    });
    toggleInput.addEventListener("change",async()=>{
      if(!crawlState||!crawlCard.currentVenueId) return;
      const venue=crawlState.venues.find(v=>v.id===crawlCard.currentVenueId);
      if(!venue) return;
      if(toggleInput.checked&&("Notification" in window)&&Notification.permission==="default"){
        try{
          await Notification.requestPermission();
        } catch (err){
          console.warn("Notification permission failed",err);
        }
      }
      venue.remind=toggleInput.checked;
      refreshCrawlReminders();
    });
    if(continueBtn){
      continueBtn.addEventListener("click",()=>{
        openCrawlAddPanel();
      });
    }
    timeButtons.forEach(btn=>{
      btn.addEventListener("click",()=>{
        if(!crawlState||!crawlCard.currentVenueId) return;
        const venue=crawlState.venues.find(v=>v.id===crawlCard.currentVenueId);
        if(!venue) return;
        const delta=btn.dataset.action==="increase" ? CRAWL_TIME_STEP_MINUTES : -CRAWL_TIME_STEP_MINUTES;
        const next=Math.max(15,venue.hangMinutes+delta);
        venue.hangMinutes=next;
        updateCrawlSchedule();
        updateCrawlCard(crawlCard.currentVenueId);
        updateCrawlList();
        refreshCrawlReminders();
      });
    });
    crawlCard={
      container,
      titleEl:container.querySelector(".crawl-card__title"),
      subtitleEl:container.querySelector(".crawl-card__subtitle"),
      addressEl:container.querySelector(".crawl-card__address"),
      timeRangeEl:container.querySelector(".crawl-card__time-range"),
      timeLengthEl:container.querySelector(".crawl-card__time-length"),
      removeBtn,
      toggleInput,
      continueBtn,
      uberWrap:container.querySelector(".crawl-card__uber"),
      uberBtn:container.querySelector(".crawl-card__uber-btn"),
      didiBtn:container.querySelector(".crawl-card__didi-btn"),
      uberText:container.querySelector(".crawl-card__uber-text")
    };
    return crawlCard;
  }

  function updateCrawlCard(venueId){
    const card=ensureCrawlCard();
    if(!crawlState||!crawlState.venues) return;
    const venue=crawlState.venues.find(v=>v.id===venueId);
    if(!venue) return;
    card.currentVenueId=venueId;
    const position=venue.crawlIndex+1;
    card.titleEl.textContent=venue.name || `Crawl stop ${position}`;
    card.subtitleEl.textContent=`Stop ${position} of ${crawlState.venues.length}`;
    card.addressEl.textContent=venue.address || formatAddress(venue.tags||{});
    card.timeRangeEl.textContent=formatTimeRange(venue.slot?.start,venue.slot?.end);
    card.timeLengthEl.textContent=`${venue.hangMinutes} min`;
    const isLast=venue.crawlIndex===crawlState.venues.length-1;
    if(isLast){
      venue.remind=false;
      card.toggleInput.checked=false;
    } else {
      card.toggleInput.checked=!!venue.remind;
    }
    card.toggleInput.closest(".crawl-card__toggle").classList.toggle("hidden",isLast);
    if(card.continueBtn){
      card.continueBtn.classList.toggle("hidden",!isLast);
    }
    const nextVenue=!isLast ? crawlState.venues[venue.crawlIndex+1] : null;
    if(nextVenue){
      card.uberWrap.classList.remove("hidden");
      const hasCoords=typeof venue.lat==="number"&&typeof venue.lng==="number"
        &&typeof nextVenue.lat==="number"&&typeof nextVenue.lng==="number";
      const distanceMeters=hasCoords ? haversine(venue.lat,venue.lng,nextVenue.lat,nextVenue.lng)*1000 : 0;
      const walkMins=Math.max(1,Math.round(distanceMeters/80));
      card.uberText.textContent=`Up next: ${nextVenue.name || "the next venue"}, ${walkMins} min walk or book a ride.`;
      const uberUrl=`https://m.uber.com/ul/?action=setPickup&dropoff[latitude]=${nextVenue.lat}&dropoff[longitude]=${nextVenue.lng}&dropoff[nickname]=${encodeURIComponent(nextVenue.name || "Next venue")}`;
      const didiUrl="https://www.didiglobal.com/";
      card.uberBtn.href=uberUrl;
      if(card.didiBtn){
        card.didiBtn.href=didiUrl;
      }
    } else {
      card.uberWrap.classList.add("hidden");
      card.uberText.textContent="";
      card.uberBtn.removeAttribute("href");
      if(card.didiBtn){
        card.didiBtn.removeAttribute("href");
      }
    }
    card.container.classList.remove("hidden");
    requestAnimationFrame(()=>card.container.classList.add("show"));
  }

  function openCrawlCard(venueId){
    hideVenueCard();
    updateCrawlCard(venueId);
  }

  function hideCrawlCard(){
    if(!crawlCard) return;
    crawlCard.container.classList.remove("show");
    crawlCard.container.classList.add("hidden");
    crawlCard.currentVenueId=null;
  }

  function ensureCrawlControls(){
    if(crawlControls) return crawlControls;
    const container=document.createElement("div");
    container.className="crawl-controls hidden";
    container.innerHTML=`
      <button class="crawl-control hidden" type="button" data-action="mode-toggle">Hide crawl</button>
      <button class="crawl-control crawl-control--icon hidden" type="button" data-action="refresh" aria-label="Refresh crawl venues">
        <span aria-hidden="true">↻</span>
      </button>
      <button class="crawl-control crawl-control--icon" type="button" data-action="list" aria-label="View crawl list">
        <span aria-hidden="true">☰</span>
      </button>
      <button class="crawl-control crawl-control--icon" type="button" data-action="clear" aria-label="Clear crawl">
        <span aria-hidden="true">×</span>
      </button>
      <button class="crawl-control crawl-control--icon" type="button" data-action="add" aria-label="Add venue">
        <span aria-hidden="true">+</span>
      </button>
      <button class="crawl-control crawl-control--icon" type="button" data-action="share" aria-label="Share crawl">
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92s2.92-1.31 2.92-2.92-1.31-2.92-2.92-2.92z"/>
        </svg>
      </button>
    `;
    document.body.appendChild(container);
    container.addEventListener("click",(event)=>{
      const btn=event.target.closest(".crawl-control");
      if(!btn) return;
      const action=btn.dataset.action;
      if(action==="mode-toggle"){
        if(isCrawlMode) exitCrawlMode();
        else enterCrawlMode();
      }
      if(action==="refresh") refreshCrawlVenues();
      if(action==="list") toggleCrawlList();
      if(action==="clear") clearCrawlAndReturnToMap();
      if(action==="add") openCrawlAddPanel();
      if(action==="share") shareCrawl();
    });
    crawlControls=container;
    return crawlControls;
  }

  function showCrawlControls(){
    const controls=ensureCrawlControls();
    const hasActiveCrawl=!!crawlState?.venues?.length;
    controls.classList.toggle("hidden",!hasActiveCrawl);
    const modeBtn=controls.querySelector('[data-action="mode-toggle"]');
    const showModeToggle=hasActiveCrawl;
    modeBtn?.classList.toggle("hidden",!showModeToggle);
    if(modeBtn){
      modeBtn.textContent=isCrawlMode ? "Hide crawl" : "View crawl";
      modeBtn.setAttribute("aria-label",isCrawlMode ? "Hide crawl" : "View crawl");
    }
    controls.querySelector('[data-action="refresh"]')?.classList.toggle("hidden",!hasActiveCrawl||!isCrawlMode);
    controls.querySelector('[data-action="list"]')?.classList.toggle("hidden",!hasActiveCrawl||!isCrawlMode);
    controls.querySelector('[data-action="clear"]')?.classList.toggle("hidden",!hasActiveCrawl);
    controls.querySelector('[data-action="add"]')?.classList.toggle("hidden",!hasActiveCrawl||!isCrawlMode);
    controls.querySelector('[data-action="share"]')?.classList.toggle("hidden",!hasActiveCrawl);
    if(hasActiveCrawl){
      hideCrawlFab();
      // Hide the favourites and saves FABs so they don't overlap the crawl controls
      if(favouritesFabButton) favouritesFabButton.classList.add("hidden");
      if(savesFabButton) savesFabButton.classList.add("hidden");
    } else {
      showCrawlFab();
      if(favouritesFabButton) favouritesFabButton.classList.remove("hidden");
      if(savesFabButton) savesFabButton.classList.remove("hidden");
    }
  }

  function hideCrawlControls(){
    if(!crawlControls) return;
    crawlControls.classList.add("hidden");
    // Restore the favourites and saves FABs when crawl controls are hidden
    if(favouritesFabButton) favouritesFabButton.classList.remove("hidden");
    if(savesFabButton) savesFabButton.classList.remove("hidden");
  }

  async function refreshCrawlVenues(){
    if(!crawlState?.venues?.length) return;
    const venueCount=Math.max(1,crawlState.venues.length);
    const orderMode=crawlState.orderMode || "location";
    const startAt=crawlState.startAt instanceof Date ? crawlState.startAt : new Date();
    const currentVenueIds=crawlState.venues.map(v=>v.id);
    const maxStepDistanceMeters=crawlState.maxStepDistanceMeters || CRAWL_MAX_STEP_METERS;
    const restoreInfo=await restoreInitialLocationViewForRefresh();
    const boundsAfterIdle=map?.getBounds?.();
    const venuesInView=await loadVenuesForCurrentBounds();
    await ensureOutdoorFlags(venuesInView);
    const baseFiltered=venuesInView.filter(v=>passesBaseCrawlFilters(v));
    const deduped=selectUniqueAddressVenues(baseFiltered.slice(),baseFiltered.length);
    const outdoorCount=deduped.filter(v=>classifyCrawlEligibility(v).isOutdoor).length;
    const nonOutdoorCount=Math.max(0,deduped.length-outdoorCount);
    const maxNonOutdoor=Math.floor(venueCount/2);
    const includeNonOutdoor=shouldIncludeNoOutdoorVenues();
    const candidateCount=includeNonOutdoor
      ? outdoorCount+Math.min(nonOutdoorCount,maxNonOutdoor)
      : outdoorCount;
    if(DEBUG_REFRESH){
      console.log("[RefreshDebug]",{
        zoomBeforeRestore: restoreInfo.currentZoom,
        zoomAfterRestore: restoreInfo.restoredZoom,
        boundsAfterIdle: boundsAfterIdle ? {
          ne:{ lat: boundsAfterIdle.getNorthEast().lat(), lng: boundsAfterIdle.getNorthEast().lng() },
          sw:{ lat: boundsAfterIdle.getSouthWest().lat(), lng: boundsAfterIdle.getSouthWest().lng() }
        } : null,
        venuesReturnedCount: venuesInView.length,
        candidatesCount: candidateCount,
        requiredStops: venueCount,
        errorBranch: candidateCount<venueCount ? "INSUFFICIENT_CANDIDATES_PRECHECK" : null
      });
    }
    if(candidateCount<venueCount){
      alert("Not enough venues available, zoom out to refresh pub crawl");
      return;
    }
    const origin=getMapCenter();
    const refreshResult=await generateCrawlVenuesFromList(venuesInView,origin,venueCount,startAt,orderMode,{ refresh:true, currentVenueIds, maxStepMeters: maxStepDistanceMeters, areaContext: "refresh" });
    if(!refreshResult.ok){
      const insufficientReasons=new Set(["NOT_ENOUGH_CANDIDATES","insufficient outdoor venues","nonOutdoor cap prevents completion","no path length N exists under maxDistance","graph too sparse"]);
      if(DEBUG_REFRESH){
        console.log("[RefreshDebug]",{
          zoomBeforeRestore: restoreInfo.currentZoom,
          zoomAfterRestore: restoreInfo.restoredZoom,
          venuesReturnedCount: venuesInView.length,
          candidatesCount: candidateCount,
          requiredStops: venueCount,
          errorBranch: insufficientReasons.has(refreshResult.reason) ? "INSUFFICIENT_BUILD_RESULT" : "GENERIC_BUILD_FAILURE",
          failureReason: refreshResult.reason || "UNKNOWN"
        });
      }
      if(insufficientReasons.has(refreshResult.reason)){
        alert("Not enough venues available, zoom out to refresh pub crawl");
      } else {
        alert(`Couldn’t build a crawl within ${formatDistanceKm(maxStepDistanceMeters/1000)} between stops. Try increasing the distance limit or reducing number of stops.`);
      }
      return;
    }
    buildCrawlState(refreshResult.venues,startAt,origin,orderMode,maxStepDistanceMeters);
    if(isCrawlMode){
      renderCrawlMarkers();
      scheduleCrawlFit("refresh");
    }
    updateCrawlList();
    refreshCrawlReminders();
    showCrawlControls();
  }


  function ensureCrawlListPanel(){
    if(crawlListPanel) return crawlListPanel;
    const panel=document.createElement("div");
    panel.className="crawl-list hidden";
    panel.innerHTML=`
      <div class="crawl-list__header">
        <div>
          <h3>Pub crawl stops</h3>
          <p class="crawl-list__subtitle"></p>
          <p class="crawl-list__notice hidden"></p>
        </div>
        <button type="button" class="crawl-list__close" aria-label="Close list">×</button>
      </div>
      <div class="crawl-list__items"></div>
    `;
    document.body.appendChild(panel);
    panel.querySelector(".crawl-list__close").addEventListener("click",()=>panel.classList.add("hidden"));
    crawlListPanel=panel;
    return panel;
  }

  function updateCrawlList(){
    if(!crawlState||!crawlState.venues) return;
    const panel=ensureCrawlListPanel();
    const items=panel.querySelector(".crawl-list__items");
    const subtitle=panel.querySelector(".crawl-list__subtitle");
    const notice=panel.querySelector(".crawl-list__notice");
    subtitle.textContent=`${crawlState.venues.length} venues · Start ${formatTime(crawlState.startAt)}`;
    if(notice){
      if(preferPubsAndBarsForCrawls && crawlState.pubBarCount===0 && crawlState.fallbackCount>0){
        notice.textContent="No pubs/bars found nearby — showing other venues instead.";
        notice.classList.remove("hidden");
      } else {
        notice.textContent="";
        notice.classList.add("hidden");
      }
    }
    items.innerHTML="";
    const firstVenueName=(crawlState.venues[0]?.name||"").trim();
    const hasFirstVenueName=!!firstVenueName;
    const hasCurrentLocation=!!(userLocation&&typeof userLocation.lat==="number"&&typeof userLocation.lng==="number");
    crawlState.venues.forEach((venue,index)=>{
      const previous=index>0 ? crawlState.venues[index-1] : null;
      const origin=crawlState.origin && typeof crawlState.origin.lat==="number" ? crawlState.origin : null;
      const originLabel=origin?.label || "start point";
      const fromPoint=previous || origin;
      const fromLabel=previous ? (previous.name || "previous venue") : originLabel;
      const distanceKm=fromPoint ? haversine(fromPoint.lat,fromPoint.lng,venue.lat,venue.lng) : 0;
      const distanceLabel=fromPoint ? `${formatDistanceKm(distanceKm)} from ${fromLabel}` : "Start of the crawl";
      const fare=estimateUberFare(distanceKm);
      let uberText=`$${fare} Uber fare`;
      if(hasFirstVenueName){
        uberText+=` to ${firstVenueName}`;
      }
      if(hasFirstVenueName&&hasCurrentLocation){
        uberText+=" from your current location.";
      } else {
        uberText+=".";
      }
      const uberLink=fromPoint
        ? `https://m.uber.com/ul/?action=setPickup&pickup[latitude]=${fromPoint.lat}&pickup[longitude]=${fromPoint.lng}&pickup[nickname]=${encodeURIComponent(fromLabel)}&dropoff[latitude]=${venue.lat}&dropoff[longitude]=${venue.lng}&dropoff[nickname]=${encodeURIComponent(venue.name || "Next venue")}`
        : "";
      const item=document.createElement("div");
      item.className="crawl-list__item";
      item.innerHTML=`
        <div>
          <div class="crawl-list__title">${venue.crawlIndex+1}. ${venue.name||"Venue"}</div>
          <div class="crawl-list__meta">${distanceLabel}</div>
          <div class="crawl-list__uber">
            <span>${uberText}</span>
            <a class="crawl-list__uber-btn" target="_blank" rel="noopener" ${fromPoint ? `href="${uberLink}"` : "aria-disabled=\"true\""}>Book Uber now</a>
          </div>
        </div>
        <div class="crawl-list__time">${formatTimeRange(venue.slot?.start,venue.slot?.end)}</div>
      `;
      item.addEventListener("click",()=>{
        if(map) panToLocation(venue.lat,venue.lng,Math.max(map.getZoom(),15));
        openCrawlCard(venue.id);
      });
      items.appendChild(item);
    });
  }

  function toggleCrawlList(){
    if(!crawlState) return;
    const panel=ensureCrawlListPanel();
    updateCrawlList();
    panel.classList.toggle("hidden");
  }

  function ensureCrawlAddPanel(){
    if(crawlAddPanel) return crawlAddPanel;
    const panel=document.createElement("div");
    panel.className="crawl-add hidden";
    panel.innerHTML=`
      <div class="crawl-add__panel">
        <div class="crawl-add__header">
          <h3>Add venues</h3>
          <button type="button" class="crawl-add__close" aria-label="Close add venues">×</button>
        </div>
        <input class="crawl-add__input" type="search" placeholder="Search by venue name">
        <div class="crawl-add__results"></div>
      </div>
    `;
    document.body.appendChild(panel);
    panel.querySelector(".crawl-add__close").addEventListener("click",()=>panel.classList.add("hidden"));
    panel.addEventListener("click",(event)=>{
      if(event.target===panel) panel.classList.add("hidden");
    });
    const input=panel.querySelector(".crawl-add__input");
    input.addEventListener("input",()=>renderCrawlAddResults(input.value));
    crawlAddPanel=panel;
    return panel;
  }

  function openCrawlAddPanel(){
    if(!crawlState) return;
    const panel=ensureCrawlAddPanel();
    panel.classList.remove("hidden");
    const input=panel.querySelector(".crawl-add__input");
    input.value="";
    input.focus();
    renderCrawlAddResults("");
  }

  function renderCrawlAddResults(query=""){
    if(!crawlState||!crawlAddPanel) return;
    const resultsEl=crawlAddPanel.querySelector(".crawl-add__results");
    resultsEl.innerHTML="";
    const term=query.trim().toLowerCase();
    if(term.length<2){
      resultsEl.innerHTML=`<div class="crawl-add__empty">Type at least 2 letters to search.</div>`;
      return;
    }
    const existingIds=new Set(crawlState.venues.map(v=>v.id));
    const existingAddressKeys=new Set(crawlState.venues.map(v=>normalizeAddressKey(v)).filter(Boolean));
    const matches=Object.values(allVenues)
      .filter(v=>v&&v.name&&v.name.toLowerCase().includes(term))
      .filter(v=>!isGloballyExcludedVenue(v))
      .filter(v=>!existingIds.has(v.id))
      .filter(v=>!existingAddressKeys.has(normalizeAddressKey(v)))
      .slice(0,10);
    if(matches.length===0){
      resultsEl.innerHTML=`<div class="crawl-add__empty">No matches found.</div>`;
      return;
    }
    matches.forEach((venue)=>{
      const row=document.createElement("button");
      row.type="button";
      row.className="crawl-add__row";
      row.innerHTML=`
        <span>
          <strong>${venue.name}</strong>
          <span class="crawl-add__meta">${formatAddress(venue.tags||{})}</span>
        </span>
        <span class="crawl-add__action">Add</span>
      `;
      row.addEventListener("click",()=>{
        if(crawlState.venues.length>=MAX_CRAWL_VENUES) return;
        if(existingAddressKeys.has(normalizeAddressKey(venue))) return;
        const nextVenue=annotateCrawlVenue({
          ...venue,
          crawlIndex:crawlState.venues.length,
          address: venue.address || formatAddress(venue.tags||{}),
          hangMinutes:CRAWL_DEFAULT_HANG_MINUTES,
          remind:false
        });
        crawlState.venues.push(nextVenue);
        const pubBarCount=crawlState.venues.filter(v=>!v.crawlFallback).length;
        crawlState.pubBarCount=pubBarCount;
        crawlState.fallbackCount=crawlState.venues.length-pubBarCount;
        updateCrawlSchedule();
        renderCrawlMarkers();
        updateCrawlList();
        crawlAddPanel.classList.add("hidden");
      });
      resultsEl.appendChild(row);
    });
  }

  function shareCrawl(){
    if(!crawlState?.venues?.length){
      window.alert("Plan a crawl first");
      return;
    }
    if(window.SunnyLiveCrawl?.startLiveSession){
      window.SunnyLiveCrawl.startLiveSession(crawlState, map);
    } else {
      console.error("[Crawl] Live crawl module not loaded");
      window.alert("Live sharing is not available right now. Please try again.");
    }
  }

  function ensureCrawlBuilder(){
    if(crawlBuilder) return crawlBuilder;
    const container=document.createElement("div");
    container.id="crawl-builder";
    container.className="crawl-builder hidden";
    container.innerHTML=`
      <div class="crawl-builder__backdrop"></div>
      <div class="crawl-builder__panel">
        <div class="crawl-builder__header">
          <h2>Plan a pub crawl</h2>
          <button type="button" class="crawl-builder__close" aria-label="Close pub crawl builder">×</button>
        </div>
        <div class="crawl-builder__loading hidden" aria-live="polite">
          <img class="crawl-builder__loading-logo" src="icons/apple-touch-icon.png" alt="Sunny logo">
          <div class="crawl-builder__loading-text">Building your pub crawl</div>
        </div>
        <div class="crawl-builder__body">
          <div class="crawl-builder__section">
            <button type="button" class="crawl-option" data-option="nearby">Plan a pub crawl nearby</button>
            <button type="button" class="crawl-option" data-option="around">Plan a pub crawl around</button>
            <label class="crawl-builder__label" for="crawl-location-input">Enter an Australian postcode or suburb</label>
            <input id="crawl-location-input" class="crawl-builder__input" type="text" placeholder="e.g. 2000 or Fitzroy" autocomplete="off">
            <div class="crawl-builder__suggestions"></div>
            <div class="crawl-builder__status" role="status"></div>
          </div>
          <div class="crawl-builder__section">
            <label class="crawl-card__toggle">
              <input type="checkbox" class="crawl-card__toggle-input" data-crawl-setting="include-no-outdoor">
              <span class="crawl-card__toggle-track"></span>
              <span class="crawl-card__toggle-label">Include venues with no outdoor area</span>
            </label>
          </div>
          <div class="crawl-builder__section crawl-start hidden">
            <h3>When do you want to start?</h3>
            <div class="crawl-builder__start-options">
              <button type="button" class="crawl-start-option" data-start="now">Now</button>
              <button type="button" class="crawl-start-option" data-start="time">Select a time</button>
            </div>
            <input class="crawl-builder__time-input hidden" type="time">
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(container);
    const closeBtn=container.querySelector(".crawl-builder__close");
    const backdrop=container.querySelector(".crawl-builder__backdrop");
    const optionButtons=Array.from(container.querySelectorAll(".crawl-option"));
    const startSection=container.querySelector(".crawl-start");
    const startButtons=Array.from(container.querySelectorAll(".crawl-start-option"));
    const includeNoOutdoorToggle=container.querySelector('[data-crawl-setting="include-no-outdoor"]');
    const timeInput=container.querySelector(".crawl-builder__time-input");
    const statusEl=container.querySelector(".crawl-builder__status");
    const input=container.querySelector(".crawl-builder__input");
    const suggestionsEl=container.querySelector(".crawl-builder__suggestions");
    const bodyEl=container.querySelector(".crawl-builder__body");
    const loadingEl=container.querySelector(".crawl-builder__loading");
    const loadingTextEl=container.querySelector(".crawl-builder__loading-text");
    let suggestionTimer=null;
    let selectedOption=null;
    let orderMode="location";
    let isBusy=false;
    let isBuildingCrawl=false;
    const STREET_TOKEN_REGEX=/\b(st|street|rd|road|ave|avenue|ln|lane|dr|drive|ct|court|cct|circuit|pde|parade|cres|crescent|pl|place|blvd|boulevard|hwy|highway|tce|terrace)\b/i;
    const UNIT_TOKEN_REGEX=/\b(unit|apt|apartment|suite|level|lvl)\b/i;
    const LEADING_STREET_NUMBER_REGEX=/^\s*\d{1,6}\s+\S+/;
    const POSTCODE_PREFIX_REGEX=/^\s*\d{4}(?:\b|\s)/;
    const REGION_RESULT_TYPES=new Set(["postal_code","locality","sublocality","administrative_area_level_1","administrative_area_level_2","postal_town"]);
    const ADDRESS_ONLY_TYPES=new Set(["street_address","premise","subpremise","route"]);

    function setStatus(message,type=""){
      statusEl.textContent=message||"";
      statusEl.className=`crawl-builder__status ${type}`.trim();
    }
    function updateInputDisabled(){
      input.disabled=isBusy || selectedOption!=="around";
    }
    function setBuilderLoading(loading,text){
      isBuildingCrawl=loading;
      if(loadingEl) loadingEl.classList.toggle("hidden",!loading);
      if(bodyEl) bodyEl.classList.toggle("hidden",loading);
      if(loadingTextEl && text) loadingTextEl.textContent=text;
    }
    function setBuilderBusy(busy,requestId=null){
      if(requestId!=null && requestId!==crawlBuildRequestId) return;
      isBusy=busy;
      optionButtons.forEach(btn=>btn.disabled=busy);
      startButtons.forEach(btn=>{
        btn.disabled=busy;
        btn.classList.toggle("is-loading",busy);
      });
      timeInput.disabled=busy;
      if(includeNoOutdoorToggle) includeNoOutdoorToggle.disabled=busy;
      updateInputDisabled();
    }
    function cancelCrawlBuild(){
      if(!isBuildingCrawl && !isCrawlBuildInProgress) return;
      crawlBuildRequestId+=1;
      isCrawlBuildInProgress=false;
      crawlBuildStartTime=null;
      setBuilderBusy(false);
      setBuilderLoading(false);
      setStatus("");
    }
    function renderSuggestions(list){
      if(!suggestionsEl) return;
      suggestionsEl.innerHTML="";
      if(!Array.isArray(list)||list.length===0) return;
      list.forEach((item)=>{
        const btn=document.createElement("button");
        btn.type="button";
        btn.className="crawl-builder__suggestion";
        btn.textContent=item.label;
        btn.addEventListener("click",()=>{
          input.value=item.label;
          crawlBuilder.locationOverride={ lat:item.lat, lng:item.lng, label:item.label, bounds:item.bounds || null, placeId:item.placeId || null };
          suggestionsEl.innerHTML="";
          setStatus("Location confirmed.","success");
          if(map&&item.bounds){
            map.fitBounds(item.bounds);
            waitForMapIdle().then(()=>setInitialLocationViewFromMap({ force:true }));
          } else if(map){
            panToLocation(item.lat,item.lng,13);
            setInitialLocationViewFromMap({ force:true });
          }
        });
        suggestionsEl.appendChild(btn);
      });
    }
    function isLikelyAddressQuery(query){
      if(!query) return false;
      return LEADING_STREET_NUMBER_REGEX.test(query)||STREET_TOKEN_REGEX.test(query)||UNIT_TOKEN_REGEX.test(query);
    }
    function isLikelyPostcodeQuery(query){
      if(!query) return false;
      return POSTCODE_PREFIX_REGEX.test(query);
    }
    function shouldIncludePrediction(prediction,allowAddressResults){
      if(!prediction||!Array.isArray(prediction.types)||prediction.types.length===0) return false;
      if(allowAddressResults) return true;
      const types=prediction.types;
      if(types.some(type=>ADDRESS_ONLY_TYPES.has(type))) return false;
      if(types.some(type=>REGION_RESULT_TYPES.has(type))) return true;
      return !types.includes("geocode");
    }
    async function fetchSuggestions(query){
      if(!query) return [];
      try{
        const { AutocompleteSuggestion }=await google.maps.importLibrary("places");
        const postcodeQuery=isLikelyPostcodeQuery(query);
        const addressQuery=!postcodeQuery&&isLikelyAddressQuery(query);
        const predictionTypes=addressQuery ? ["address"] : ["(regions)"];
        const { suggestions=[] }=await AutocompleteSuggestion.fetchAutocompleteSuggestions({
          input: query,
          types: predictionTypes,
          includedRegionCodes: ["au"],
          language: "en-AU"
        });
        const filtered=suggestions
          .filter(s=>shouldIncludePrediction({ types: s.placePrediction?.types||[] },addressQuery))
          .slice(0,5);
        if(!filtered.length) return [];
        const detailPromises=filtered.map(async s=>{
          try{
            const place=s.placePrediction.toPlace();
            await place.fetchFields({ fields:["location","viewport","formattedAddress","displayName","addressComponents"] });
            logPlacesApiCall({ callType:"place_details", billingTier:"pro", placeId:s.placePrediction.placeId, reason:"crawl" });
            if(!place.location) return null;
            return {
              label: place.formattedAddress||place.displayName||s.placePrediction.text?.text||"",
              lat: place.location.lat(),
              lng: place.location.lng(),
              bounds: place.viewport||null,
              placeId: s.placePrediction.placeId,
              addressComponents: place.addressComponents||[]
            };
          } catch{ return null; }
        });
        const results=await Promise.all(detailPromises);
        return results.filter(Boolean);
      } catch(e){
        if(DEV_PLACES_LOGGING) console.warn("[Places] fetchSuggestions failed:",e);
        return [];
      }
    }

    function setSelectedOption(option){
      selectedOption=option;
      optionButtons.forEach(btn=>btn.classList.toggle("is-selected",btn.dataset.option===option));
      updateInputDisabled();
      if(option==="around") input.focus();
      startSection.classList.remove("hidden");
    }
    optionButtons.forEach(btn=>{
      btn.addEventListener("click",async()=>{
        if(btn.disabled) return;
        setStatus("");
        const option=btn.dataset.option;
        setSelectedOption(option);
        if(option==="around"){
          crawlBuilder.locationOverride=null;
          if(!input.value.trim()){
            setStatus("Enter a suburb or postcode, then pick a location.","error");
          }
        } else {
          crawlBuilder.locationOverride=null;
          if(suggestionsEl) suggestionsEl.innerHTML="";
        }
      });
    });

    if(includeNoOutdoorToggle){
      includeNoOutdoorToggle.checked=shouldIncludeNoOutdoorVenues();
      includeNoOutdoorToggle.addEventListener("change",()=>{
        persistIncludeNoOutdoorPreference(includeNoOutdoorToggle.checked);
      });
    }

    startButtons.forEach(btn=>{
      btn.addEventListener("click",async()=>{
        if(!selectedOption){
          setStatus("Choose where you'd like to crawl first.","error");
          return;
        }
        startButtons.forEach(b=>b.classList.toggle("is-selected",b===btn));
        const startType=btn.dataset.start;
        if(startType==="time"){
          timeInput.classList.remove("hidden");
          timeInput.focus();
          return;
        }
        timeInput.classList.add("hidden");
        const startAt=new Date();
        await buildCrawlFromBuilder(selectedOption,startAt);
      });
    });

    timeInput.addEventListener("change",async()=>{
      if(!selectedOption) return;
      const startAt=buildStartDateFromInput(timeInput.value);
      await buildCrawlFromBuilder(selectedOption,startAt);
    });

    input.addEventListener("input",()=>{
      if(input.disabled){
        setStatus("");
        if(suggestionsEl) suggestionsEl.innerHTML="";
        return;
      }
      const query=input.value.trim();
      crawlBuilder.locationOverride=null;
      if(suggestionTimer) clearTimeout(suggestionTimer);
      if(query.length<2){
        if(suggestionsEl) suggestionsEl.innerHTML="";
        setStatus("");
        return;
      }
      suggestionTimer=setTimeout(async()=>{
        const list=await fetchSuggestions(query);
        renderSuggestions(list);
        if(list.length===0) setStatus("No matches yet. Try another suburb or postcode.","error");
        else setStatus("");
      },300);
    });

    closeBtn.addEventListener("click",()=>{
      cancelCrawlBuild();
      container.classList.add("hidden");
    });
    backdrop.addEventListener("click",()=>{
      cancelCrawlBuild();
      container.classList.add("hidden");
    });

    crawlBuilder={
      container,
      startSection,
      timeInput,
      statusEl,
      input,
      setBusy: setBuilderBusy,
      setLoading: setBuilderLoading,
      locationOverride:null,
      get orderMode(){ return orderMode; },
      reset(){
        selectedOption="nearby";
        optionButtons.forEach(btn=>btn.classList.remove("is-selected","is-loading"));
        const nearbyButton=container.querySelector('.crawl-option[data-option="nearby"]');
        nearbyButton?.classList.add("is-selected");
        setBuilderBusy(false);
        setBuilderLoading(false);
        crawlBuilder.locationOverride=null;
        if(suggestionsEl) suggestionsEl.innerHTML="";
        orderMode="location";
        if(includeNoOutdoorToggle) includeNoOutdoorToggle.checked=shouldIncludeNoOutdoorVenues();
        startButtons.forEach(btn=>btn.classList.remove("is-selected"));
        startSection.classList.remove("hidden");
        timeInput.classList.add("hidden");
        setStatus("");
      }
    };
    return crawlBuilder;
  }

  function openCrawlBuilder(){
    const builder=ensureCrawlBuilder();
    builder.container.classList.remove("hidden");
    builder.reset();
  }

  function resetCrawlBuilderState(){
    if(!crawlBuilder) return;
    crawlBuilder.reset?.();
    if(crawlBuilder.input) crawlBuilder.input.value="";
    crawlBuilder.locationOverride=null;
    const suggestions=crawlBuilder.container?.querySelector(".crawl-builder__suggestions");
    if(suggestions) suggestions.innerHTML="";
  }

  async function buildCrawlFromBuilder(option,startAt){
    if(!option||isCrawlBuildInProgress) return;
    crawlBuildStartTime=performance.now();
    const requestId=++crawlBuildRequestId;
    isCrawlBuildInProgress=true;
    crawlBuilder?.setBusy(true,requestId);
    if(crawlBuilder?.setLoading){
      crawlBuilder.setLoading(true,"Building your pub crawl");
    }
    const deviceLocation=userLocation ? { ...userLocation } : null;
    const selectedAreaCenter=option==="around" ? crawlBuilder?.locationOverride : null;
    const distanceSteps=[200,350,500,750,1000,1500,2000];
    const radiusSteps=Array.from(new Set([
      Math.max(1200,distanceSteps[0]*6),
      1500,
      2000,
      3000,
      4000
    ])).sort((a,b)=>a-b);
    const targetCount=4;
    const logBuild=(payload)=>{
      if(!DEV_CRAWL_LOGGING) return;
      console.log("[Crawl] build",payload);
    };
    const resolveCenter=async()=>{
      if(option==="around"){
        if(!crawlBuilder?.locationOverride) return null;
        const override=crawlBuilder.locationOverride;
        if(typeof override.lat==="number"&&typeof override.lng==="number") return override;
        if(override.placeId){
          let details=null;
          try{
            const { Place }=await google.maps.importLibrary("places");
            const place=new Place({ id: override.placeId });
            await place.fetchFields({ fields:["location","viewport","formattedAddress","displayName"] });
            logPlacesApiCall({ callType:"place_details", billingTier:"pro", placeId:override.placeId, reason:"crawl" });
            if(place.location){
              details={
                lat: place.location.lat(),
                lng: place.location.lng(),
                label: place.formattedAddress||place.displayName||override.label||"",
                bounds: place.viewport||null,
                placeId: override.placeId
              };
            }
          } catch(e){ details=null; }
          if(requestId!==crawlBuildRequestId) return null;
          if(details){
            crawlBuilder.locationOverride={ ...override, ...details };
          }
          return details;
        }
        return null;
      }
      return getCrawlOrigin();
    };
    try{
      const center=await resolveCenter();
      if(requestId!==crawlBuildRequestId) return;
      if(!center){
        if(crawlBuilder?.statusEl){
          if(crawlBuilder?.setLoading) crawlBuilder.setLoading(false);
          crawlBuilder.statusEl.textContent="Choose a location from the list first.";
          crawlBuilder.statusEl.className="crawl-builder__status error";
        }
        return;
      }
      if(option==="around"&&center){
        saveInitialLocationView({ center:{ lat:center.lat, lng:center.lng }, zoom: map?.getZoom?.() ?? 13 });
      }
      const orderMode=crawlBuilder?.orderMode || "location";
      let buildResult={ ok:false, reason:"NOT_ENOUGH_CANDIDATES" };
      let usedDistance=null;
      let usedRadius=null;
      let lastStats=null;
      for(const radius of radiusSteps){
        if(requestId!==crawlBuildRequestId) return;
        if(crawlBuilder?.setLoading){
          crawlBuilder.setLoading(true,"Finding venues…");
        }
        await fetchCrawlVenuesForCenter(center,requestId,radius);
        if(requestId!==crawlBuildRequestId) return;
        const { candidates, stats }=getCrawlCandidatesFromStore(center,radius);
        lastStats=stats;
        logBuild({
          requestId,
          centerUsedForCrawl:center,
          venueSearchRadiusMeters: radius,
          requiredStops: targetCount,
          actualCandidates: candidates.length,
          ...stats
        });
        if(candidates.length<targetCount){
          buildResult={ ok:false, reason:"NOT_ENOUGH_CANDIDATES" };
          continue;
        }
        if(crawlBuilder?.setLoading){
          crawlBuilder.setLoading(true,"Building your pub crawl");
        }
        for(const step of distanceSteps){
          const attempt=await generateCrawlVenuesFromList(candidates.slice(),center,targetCount,startAt,orderMode,{ maxStepMeters: step, areaContext: "initial-build" });
          if(attempt.ok){
            buildResult=attempt;
            usedDistance=step;
            usedRadius=radius;
            break;
          }
          if(attempt.reason==="NOT_ENOUGH_CANDIDATES"||attempt.reason==="INVALID_COORDS"){
            buildResult=attempt;
            break;
          }
          buildResult=attempt;
        }
        if(buildResult.ok) break;
      }
      if(requestId!==crawlBuildRequestId) return;
      if(buildResult.ok && !usedDistance){
        usedDistance=distanceSteps[0];
      }
      if(!buildResult.ok){
        if(crawlBuilder?.statusEl){
          if(crawlBuilder?.setLoading) crawlBuilder.setLoading(false);
          const maxDistance=distanceSteps[distanceSteps.length-1];
          const maxRadius=radiusSteps[radiusSteps.length-1];
          const distanceLimitKm=formatDistanceKm(maxDistance/1000);
          const detail=DEV_CRAWL_LOGGING && lastStats
            ? ` Tried radius=${maxRadius}m, candidates=${lastStats.candidatesAfterDedup}, requiredStops=${targetCount}, maxStep=${maxDistance}m.`
            : "";
          if(buildResult.reason==="NOT_ENOUGH_CANDIDATES"){
            crawlBuilder.statusEl.textContent=`Not enough venues in this area to build a crawl. Try another suburb or reduce the number of stops.${detail}`;
          } else if(buildResult.reason==="INVALID_COORDS"){
            crawlBuilder.statusEl.textContent=`Some venues are missing location data for this area. Try another suburb or reduce the number of stops.${detail}`;
          } else {
            crawlBuilder.statusEl.textContent=`Couldn’t build a crawl within ${distanceLimitKm} between stops for this area. Try increasing the distance limit or reducing number of stops.${detail}`;
          }
          crawlBuilder.statusEl.className="crawl-builder__status error";
        }
        if(buildResult.reason==="NOT_ENOUGH_CANDIDATES"){
          trackEvent("not_enough_venues_shown",{
            radius_m: radiusSteps[radiusSteps.length-1],
            results_count: lastStats?.candidatesAfterDedup ?? 0,
            reason: "too_few_results"
          });
        } else {
          trackEvent("error_shown",{
            error_type: "unknown",
            component: "crawl"
          });
        }
        crawlBuildStartTime=null;
        logBuild({
          requestId,
          deviceLocation,
          selectedAreaCenter,
          centerUsedForCrawl:center,
          venueSearchRadiusMeters: radiusSteps[radiusSteps.length-1],
          maxStepDistanceMeters: distanceSteps[distanceSteps.length-1],
          failureReason: buildResult.reason || "NO_VALID_PATH_WITHIN_CONSTRAINTS",
          ...(lastStats || {})
        });
        return;
      }
      logBuild({
        requestId,
        deviceLocation,
        selectedAreaCenter,
        centerUsedForCrawl:center,
        venueCountUsed: lastStats?.candidatesAfterDedup ?? 0,
        maxStepDistanceMeters: usedDistance,
        venueSearchRadiusMeters: usedRadius,
        maxStepDistanceUsedMeters: buildResult.maxStepDistanceMeters
      });
      buildCrawlState(buildResult.venues,startAt,center,orderMode,usedDistance);
      const maxLegDistance=buildResult.maxStepDistanceMeters || usedDistance;
      const buildTimeSeconds=crawlBuildStartTime ? (performance.now()-crawlBuildStartTime)/1000 : null;
      const crawlPayload={
        venue_count: buildResult.venues.length
      };
      if(buildTimeSeconds!=null) crawlPayload.build_time_s=Number(buildTimeSeconds.toFixed(2));
      if(Number.isFinite(maxLegDistance)){
        crawlPayload.max_leg_distance_m=maxLegDistance;
        crawlPayload.contains_over_200m_leg=maxLegDistance>200;
      }
      trackEvent("crawl_created",crawlPayload);
      crawlBuildStartTime=null;
      hasAutoFitCrawlOnLoad=false;
      enterCrawlMode({ autoFit:true });
      updateCrawlList();
      refreshCrawlReminders();
      if(crawlBuilder?.container) crawlBuilder.container.classList.add("hidden");
    } finally {
      if(requestId===crawlBuildRequestId){
        isCrawlBuildInProgress=false;
        crawlBuilder?.setBusy(false,requestId);
        if(crawlBuilder?.setLoading) crawlBuilder.setLoading(false);
      }
    }
  }

  function ensureCrawlFab(){
    if(document.getElementById("crawl-fab")) return;
    const container=ensureBottomRightActions();
    const button=document.createElement("button");
    button.id="crawl-fab";
    button.className="crawl-fab";
    button.type="button";
    button.textContent="Plan a pub crawl";
    button.addEventListener("click",openCrawlBuilder);
    container.appendChild(button);
  }

  function showCrawlFab(){
    const button=document.getElementById("crawl-fab");
    if(button) button.classList.remove("hidden");
  }

  function hideCrawlFab(){
    const button=document.getElementById("crawl-fab");
    if(button) button.classList.add("hidden");
  }

  function ensureFavouritesFab(){
    if(favouritesFabButton) return favouritesFabButton;
    const container=ensureBottomRightActions();
    const button=document.createElement("button");
    button.id="favourites-fab";
    button.className="fav-fab";
    button.type="button";
    button.setAttribute("aria-label","Favourites");
    button.innerHTML='<span class="fav-fab__icon" aria-hidden="true">♡</span><span class="fav-fab__badge hidden">0</span>';
    button.addEventListener("click",()=>toggleFavouritesSheet());
    container.appendChild(button);
    favouritesFabButton=button;
    favouritesFabBadge=button.querySelector(".fav-fab__badge");
    updateFavouritesFab();
    return button;
  }

  // Insert Wishlist button between Crawl and Favourites controls.
  function ensureSavesFab(){
    if(savesFabButton) return savesFabButton;
    const container=ensureBottomRightActions();
    const button=document.createElement("button");
    button.id="saves-fab";
    button.className="saves-fab";
    button.type="button";
    button.setAttribute("aria-label","Wishlist");
    button.innerHTML=`
      <svg class="saves-fab__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 3.75A2.25 2.25 0 0 1 8.25 1.5h7.5A2.25 2.25 0 0 1 18 3.75v18.45a.3.3 0 0 1-.47.25L12 18.4l-5.53 4.05a.3.3 0 0 1-.47-.25V3.75Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>
      <span class="saves-fab__badge hidden">0</span>`;
    button.addEventListener("click",()=>toggleSavesSheet());
    container.appendChild(button);
    savesFabButton=button;
    savesFabBadge=button.querySelector(".saves-fab__badge");
    updateSavesFab();
    return button;
  }

  function ensureSavesSheet(){
    if(savesSheet&&savesBackdrop) return { sheet:savesSheet, backdrop:savesBackdrop };
    const backdrop=document.createElement("div");
    backdrop.className="backdrop";
    backdrop.setAttribute("aria-hidden","true");
    const sheet=document.createElement("div");
    sheet.className="sheet saves-sheet";
    sheet.setAttribute("role","dialog");
    sheet.setAttribute("aria-modal","true");
    sheet.setAttribute("aria-label","Wishlist");
    sheet.innerHTML=`
      <div class="sheet-head">
        <h3>Wishlist</h3>
        <button class="icon-btn" type="button" aria-label="Close Wishlist">×</button>
      </div>
      <div class="saves-sheet__sort-area">
        <div class="saves-sheet__sort-label">Sort by</div>
        <div class="saves-sheet__sort-wrap">
          <button type="button" class="saves-sort is-active" data-sort="recent">Recently added</button>
          <button type="button" class="saves-sort" data-sort="nearby">Nearby</button>
        </div>
        <div class="saves-sheet__sort-note hidden" role="status" aria-live="polite"></div>
      </div>
      <div class="sheet-body saves-sheet__body"></div>
    `;
    document.body.appendChild(backdrop);
    document.body.appendChild(sheet);
    backdrop.addEventListener("click",closeSavesSheet);
    sheet.querySelector(".icon-btn")?.addEventListener("click",closeSavesSheet);
    sheet.querySelectorAll(".saves-sort").forEach((button)=>{
      button.addEventListener("click",()=>{
        savesSortMode=button.dataset.sort==="nearby"?"nearby":"recent";
        if(savesSortMode==="nearby"&&userLocation===null) requestUserLocationOnce();
        renderSavesSheet();
      });
    });
    savesBackdrop=backdrop;
    savesSheet=sheet;
    savesSheetBody=sheet.querySelector(".saves-sheet__body");
    renderSavesSheet();
    return { sheet, backdrop };
  }

  function openSavesSheet(){
    ensureSavesSheet();
    if(userLocation===null) requestUserLocationOnce();
    renderSavesSheet();
    savesBackdrop?.classList.add("show");
    savesSheet?.classList.add("show");
  }

  function closeSavesSheet(){
    savesBackdrop?.classList.remove("show");
    savesSheet?.classList.remove("show");
  }

  function toggleSavesSheet(){
    ensureSavesSheet();
    const isOpen=savesSheet?.classList.contains("show");
    if(isOpen) closeSavesSheet();
    else openSavesSheet();
  }

  function getShortAddress(address){
    const text=String(address||"").trim();
    if(!text) return "Address unavailable";
    return text.split(",").slice(0,2).join(", ").trim()||text;
  }

  async function openVenueFromSave(entry){
    if(!entry||!map) return;
    closeSavesSheet();
    map.panTo({ lat: entry.lat, lng: entry.lng });
    if((map.getZoom?.()||0)<16) map.setZoom(16);
    const venue=allVenues?.[entry.placeId];
    if(venue){
      openVenueId=venue.id;
      showVenueCard(venue);
      return;
    }
    openVenueId=entry.placeId;
    const marker=markersById.get(entry.placeId);
    if(marker&&google?.maps?.event){
      google.maps.event.trigger(marker,"click");
      return;
    }
    const placeId=String(entry.placeId||"").trim();
    if(placeId){
      try{
        const loaded=await getVenueDetailsByPlaceIdWithRetry(placeId);
        if(loaded){
          mergeVenues([loaded]);
          showVenueCard(loaded);
          return;
        }
      } catch {}
    }
    showAppToast("Venue not currently loaded on map. Zoom in or move map to load it.");
  }

  function renderSavesSheet(){
    if(!savesSheetBody) return;
    const hasUserLocation=!!(userLocation&&typeof userLocation.lat==="number"&&typeof userLocation.lng==="number");
    const canUseNearby=savesSortMode==="nearby"&&hasUserLocation;
    const sortNote=savesSheet?.querySelector(".saves-sheet__sort-note");
    if(savesSheet){
      if(!hasUserLocation&&savesSortMode==="nearby"){
        if(sortNote){
          sortNote.textContent="Enable location to sort by Nearby.";
          sortNote.classList.remove("hidden");
        }
      } else if(sortNote){
        sortNote.textContent="";
        sortNote.classList.add("hidden");
      }
      savesSheet.querySelectorAll(".saves-sort").forEach((button)=>{
        button.classList.toggle("is-active",button.dataset.sort===savesSortMode);
      });
    }
    const sorted=savesList.slice().sort((a,b)=>{
      if(canUseNearby){
        const aHasCoords=Number.isFinite(a.lat)&&Number.isFinite(a.lng);
        const bHasCoords=Number.isFinite(b.lat)&&Number.isFinite(b.lng);
        if(aHasCoords&&!bHasCoords) return -1;
        if(!aHasCoords&&bHasCoords) return 1;
        if(!aHasCoords&&!bHasCoords) return parseAddedAt(b.addedAt)-parseAddedAt(a.addedAt);
        const da=haversine(userLocation.lat,userLocation.lng,a.lat,a.lng);
        const db=haversine(userLocation.lat,userLocation.lng,b.lat,b.lng);
        return da-db;
      }
      return parseAddedAt(b.addedAt)-parseAddedAt(a.addedAt);
    });
    if(!sorted.length){
      savesSheetBody.innerHTML='<div class="saves-empty">Your Wishlist is empty. Tap Wishlist on a venue to add it here.</div>';
      return;
    }
    savesSheetBody.innerHTML="";
    sorted.forEach((entry)=>{
      const row=document.createElement("div");
      row.className="saves-row";
      row.innerHTML=`
        <div class="saves-row__content">
          <div class="saves-row__name"></div>
          <div class="saves-row__meta"></div>
        </div>
        <div class="saves-row__actions">
          <button type="button" class="saves-row__btn" data-action="view">View</button>
          <button type="button" class="saves-row__btn saves-row__btn--remove" data-action="remove">Remove</button>
        </div>
      `;
      row.querySelector(".saves-row__name").textContent=entry.name;
      row.querySelector(".saves-row__meta").textContent=getShortAddress(entry.address);
      row.querySelector('[data-action="view"]').addEventListener("click",()=>openVenueFromSave(entry));
      row.querySelector('[data-action="remove"]').addEventListener("click",()=>{
        if(removeSave(entry.placeId)) showAppToast("Removed from Wishlist");
      });
      savesSheetBody.appendChild(row);
    });
  }

  function ensureFavouritesSheet(){
    if(favouritesSheet&&favouritesBackdrop) return { sheet:favouritesSheet, backdrop:favouritesBackdrop };
    const backdrop=document.createElement("div");
    backdrop.className="backdrop";
    backdrop.setAttribute("aria-hidden","true");
    const sheet=document.createElement("div");
    sheet.className="sheet favourites-sheet";
    sheet.setAttribute("role","dialog");
    sheet.setAttribute("aria-modal","true");
    sheet.setAttribute("aria-label","Favourites");
    sheet.innerHTML=`
      <div class="sheet-head">
        <h3>Favourites</h3>
        <button class="icon-btn" type="button" aria-label="Close favourites">×</button>
      </div>
      <div class="sheet-body favourites-sheet__body"></div>
    `;
    document.body.appendChild(backdrop);
    document.body.appendChild(sheet);
    backdrop.addEventListener("click",closeFavouritesSheet);
    sheet.querySelector(".icon-btn")?.addEventListener("click",closeFavouritesSheet);
    favouritesBackdrop=backdrop;
    favouritesSheet=sheet;
    favouritesSheetBody=sheet.querySelector(".favourites-sheet__body");
    renderFavouritesSheet();
    return { sheet, backdrop };
  }

  function openFavouritesSheet(){
    ensureFavouritesSheet();
    renderFavouritesSheet();
    favouritesBackdrop?.classList.add("show");
    favouritesSheet?.classList.add("show");
  }

  function closeFavouritesSheet(){
    favouritesBackdrop?.classList.remove("show");
    favouritesSheet?.classList.remove("show");
  }

  function toggleFavouritesSheet(){
    ensureFavouritesSheet();
    const isOpen=favouritesSheet?.classList.contains("show");
    if(isOpen) closeFavouritesSheet();
    else openFavouritesSheet();
  }

  async function openVenueFromFavourite(entry){
    if(!entry||!map) return;
    closeFavouritesSheet();
    map.panTo({ lat: entry.lat, lng: entry.lng });
    if((map.getZoom?.()||0)<16) map.setZoom(16);
    const venue=allVenues?.[entry.placeId];
    if(venue){
      openVenueId=venue.id;
      showVenueCard(venue);
      return;
    }
    openVenueId=entry.placeId;
    const marker=markersById.get(entry.placeId);
    if(marker&&google?.maps?.event){
      google.maps.event.trigger(marker,"click");
      return;
    }
    const placeId=String(entry.placeId||"").trim();
    if(placeId){
      try{
        const loaded=await getVenueDetailsByPlaceIdWithRetry(placeId);
        if(loaded){
          mergeVenues([loaded]);
          showVenueCard(loaded);
          return;
        }
      } catch {}
    }
    showAppToast("Venue details unavailable");
  }

  function renderFavouritesSheet(){
    if(!favouritesSheetBody) return;
    const sorted=favouritesList
      .slice()
      .sort((a,b)=>parseSavedAt(b.savedAt)-parseSavedAt(a.savedAt));
    if(!sorted.length){
      favouritesSheetBody.innerHTML='<div class="favourites-empty">No favourites yet — tap the heart on a venue to save it.</div>';
      return;
    }
    favouritesSheetBody.innerHTML="";
    sorted.forEach((entry)=>{
      const row=document.createElement("div");
      row.className="favourites-row";
      row.innerHTML=`
        <div class="favourites-row__content">
          <div class="favourites-row__name"></div>
          <div class="favourites-row__meta"></div>
        </div>
        <div class="favourites-row__actions">
          <button type="button" class="favourites-row__btn" data-action="view">View</button>
          <button type="button" class="favourites-row__btn favourites-row__btn--remove" data-action="remove" aria-label="Remove favourite">♥</button>
        </div>
      `;
      row.querySelector(".favourites-row__name").textContent=entry.name;
      row.querySelector(".favourites-row__meta").textContent=entry.address||"Address unavailable";
      row.querySelector('[data-action="view"]').addEventListener("click",()=>openVenueFromFavourite(entry));
      row.querySelector('[data-action="remove"]').addEventListener("click",()=>{
        if(removeFavourite(entry.placeId)) showAppToast("Removed from favourites");
      });
      favouritesSheetBody.appendChild(row);
    });
  }

  function addLocateControl(){
    if(!map) return;
    const container=document.createElement("div");
    container.className="locate-control";
    const button=document.createElement("button");
    button.type="button";
    button.className="locate-button";
    button.setAttribute("aria-label","Locate me");
    button.innerHTML=`<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M11 3.06V1h2v2.06A8.01 8.01 0 0 1 20.94 11H23v2h-2.06A8.01 8.01 0 0 1 13 20.94V23h-2v-2.06A8.01 8.01 0 0 1 3.06 13H1v-2h2.06A8.01 8.01 0 0 1 11 3.06ZM12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm0 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z"/></svg>`;
    locateButton=button;
    container.appendChild(button);
    button.addEventListener("click",(event)=>{
      event.stopPropagation();
      locateUser();
    });
    map.controls[google.maps.ControlPosition.LEFT_BOTTOM].push(container);
  }

  function ensureRatingCard(){
    if(ratingCard) return ratingCard;
    const container=document.createElement("div");
    container.id="rating-card";
    container.className="rating-card hidden";
    container.innerHTML=`
      <div class="rating-card__backdrop"></div>
      <div class="rating-card__panel">
        <div class="rating-card__header">
          <div>
            <div class="rating-card__title">Rate the outdoor area</div>
            <div class="rating-card__subtitle">Tap the stars to rate this outdoor space</div>
          </div>
          <button class="rating-card__close" type="button" aria-label="Close rating">×</button>
        </div>
        <div class="rating-card__stars" role="radiogroup" aria-label="Outdoor area rating">
          <button class="rating-star" type="button" data-value="1" aria-label="1 star">★</button>
          <button class="rating-star" type="button" data-value="2" aria-label="2 stars">★</button>
          <button class="rating-star" type="button" data-value="3" aria-label="3 stars">★</button>
          <button class="rating-star" type="button" data-value="4" aria-label="4 stars">★</button>
          <button class="rating-star" type="button" data-value="5" aria-label="5 stars">★</button>
        </div>
        <button class="rating-card__submit" type="button" disabled>Submit rating</button>
      </div>`;
    document.body.appendChild(container);
    const stars=Array.from(container.querySelectorAll(".rating-star"));
    const submitBtn=container.querySelector(".rating-card__submit");
    const closeBtn=container.querySelector(".rating-card__close");
    const backdrop=container.querySelector(".rating-card__backdrop");
    const titleEl=container.querySelector(".rating-card__title");
    let selected=0;
    function setSelected(val){
      selected=val;
      stars.forEach(star=>{
        const value=Number(star.dataset.value);
        star.classList.toggle("is-active",value<=val);
      });
      submitBtn.disabled=val<=0;
    }
    stars.forEach(star=>{
      star.addEventListener("click",()=>setSelected(Number(star.dataset.value)));
    });
    const close=()=>{
      container.classList.add("hidden");
      container.classList.remove("show");
      container.removeAttribute("data-venue-id");
      setSelected(0);
    };
    submitBtn.addEventListener("click",()=>{
      const venueId=container.dataset.venueId;
      if(!venueId||selected<=0) return;
      recordRating(venueId,selected);
      close();
    });
    backdrop.addEventListener("click",close);
    closeBtn.addEventListener("click",close);
    ratingCard={container,setSelected,titleEl};
    return ratingCard;
  }

  function openRatingCard(v){
    const { rated } = getRatingEntry(v.id);
    if(rated) return;
    const card=ensureRatingCard();
    card.container.dataset.venueId=v.id;
    card.titleEl.textContent=v.name?`Rate the outdoor area at ${v.name}`:"Rate the outdoor area";
    card.setSelected(0);
    card.container.classList.remove("hidden");
    requestAnimationFrame(()=>card.container.classList.add("show"));
  }

  function setLocateLoading(isLoading){
    if(!locateButton) return;
    locateButton.disabled=isLoading;
    locateButton.classList.toggle("is-loading",isLoading);
  }

  function locateUser(){
    if(!navigator.geolocation||!map){ console.warn("Geolocation not available"); return; }
    setLocateLoading(true);
    const opts={enableHighAccuracy:true,timeout:10000,maximumAge:0};
    const onComplete=()=>setLocateLoading(false);
    navigator.geolocation.getCurrentPosition((p)=>{
      if(acceptAccurateLocation(p,{shouldCenter:true,forceCenter:true,onComplete})) return;
    },(err)=>{
      console.warn("Locate failed",err);
      onComplete();
    },opts);
  }

  // ── Search (suburbs, cities and venues) ──────────────────────────────────────
  // One box in the header backed by Places Autocomplete (New), billed per request:
  // no session tokens are sent, on purpose, because a search never ends in a
  // Place Details Pro call. Pure logic (type filters, LRU) lives in js/search-core.js.
  //
  // Google calls made from here, each logged to places_api_calls:
  //   search_autocomplete  / autocomplete_request         places:autocomplete
  //   search_place_details / essentials                   location + viewport | formattedAddress
  //   search_place_details / enterprise_plus_atmosphere   outdoor seating check (capped, deduped server-side)
  const SearchCore=window.SunnySearch||null;
  const SEARCH_DEBOUNCE_MS=350;
  const SEARCH_MIN_CHARS=3;
  const SEARCH_MAX_AUTOCOMPLETE_CALLS=40;   // per page load
  const SEARCH_MAX_VERIFY_CALLS=5;          // Enterprise + Atmosphere checks per page load
  const SEARCH_AUTOCOMPLETE_URL="https://places.googleapis.com/v1/places:autocomplete";
  const SEARCH_AUTOCOMPLETE_FIELD_MASK="suggestions.placePrediction.placeId,suggestions.placePrediction.types,suggestions.placePrediction.structuredFormat";
  const SEARCH_AC_CACHE_KEY="sunny-search-ac-v1";
  const SEARCH_AC_CACHE_MAX=50;
  const SEARCH_PLACE_CACHE_KEY="sunny-search-place-v1";
  const SEARCH_PLACE_CACHE_MAX=50;
  const SEARCH_CACHE_TTL_MS=1000*60*30;
  const SEARCH_CACHE_CELL_DEG=1;
  // Smallest masks that stay on Place Details Essentials. displayName and googleMapsUri
  // are Pro fields, so the name comes from the prediction and the Maps link from the place_id.
  const SEARCH_GEO_FIELDS=["location","viewport"];
  const SEARCH_VENUE_FIELDS=["location","formattedAddress"];
  // One Enterprise + Atmosphere call that also returns the position, so a verified
  // venue never needs a second (Essentials) call. The Maps SDK names the REST field
  // `outdoorSeating` as `hasOutdoorSeating` and rejects the REST spelling.
  const SEARCH_VERIFY_FIELDS=["location","formattedAddress","hasOutdoorSeating","servesBeer","servesWine","servesCocktails"];
  const SEARCH_CAP_MESSAGE="Showing Sunny venues only for now. Move the map to explore other areas.";

  const searchAcCache=SearchCore ? SearchCore.lruLoad(SEARCH_AC_CACHE_KEY) : new Map();
  const searchPlaceCache=SearchCore ? SearchCore.lruLoad(SEARCH_PLACE_CACHE_KEY) : new Map();
  const searchProspectsRecorded=new Set();
  let searchEls=null;
  let searchTimer=null;
  let searchController=null;
  let searchSeq=0;
  let searchAutocompleteCalls=0;
  let searchVerifyCalls=0;
  let searchItems=[];
  let searchActiveIndex=-1;
  let searchTempMarker=null;
  let searchCard=null;

  function setupSearch(){
    if(searchEls||!SearchCore) return;
    const mount=document.getElementById("searchMount")||document.querySelector(".toolbar .spacer");
    if(!mount) return;
    const root=document.createElement("div");
    root.className="search";
    root.innerHTML=`
      <label class="search__label" for="searchInput">Search for a suburb, city or venue</label>
      <input id="searchInput" class="search__input" type="search" inputmode="search" enterkeyhint="search"
        placeholder="Search suburb, city or venue" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"
        role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="searchListbox" aria-haspopup="listbox">
      <button class="search__clear" type="button" aria-label="Clear search" hidden>×</button>
      <div class="search__panel" hidden>
        <div class="search__status" role="status" aria-live="polite"></div>
        <div id="searchListbox" class="search__listbox" role="listbox" aria-label="Search results"></div>
      </div>`;
    mount.appendChild(root);
    searchEls={
      root,
      input:root.querySelector(".search__input"),
      clear:root.querySelector(".search__clear"),
      panel:root.querySelector(".search__panel"),
      status:root.querySelector(".search__status"),
      listbox:root.querySelector(".search__listbox")
    };
    const { input, clear, listbox }=searchEls;
    input.addEventListener("input",onSearchInput);
    input.addEventListener("keydown",onSearchKeydown);
    input.addEventListener("focus",()=>{
      if(searchItems.length||searchEls.status.textContent) openSearchPanel();
    });
    clear.addEventListener("click",()=>{
      resetSearchInput();
      input.focus();
    });
    // Keep focus in the input while tapping a result, then select on click.
    listbox.addEventListener("pointerdown",(event)=>{ if(event.target.closest("[role=option]")) event.preventDefault(); });
    listbox.addEventListener("click",(event)=>{
      const option=event.target.closest("[role=option]");
      if(!option) return;
      const item=searchItems[Number(option.dataset.index)];
      if(item) selectSearchResult(item);
    });
    document.addEventListener("pointerdown",(event)=>{
      if(searchEls.panel.hidden||root.contains(event.target)) return;
      closeSearchPanel();
    });
  }

  function resetSearchInput(){
    if(!searchEls) return;
    if(searchTimer){ clearTimeout(searchTimer); searchTimer=null; }
    if(searchController){ searchController.abort(); searchController=null; }
    searchSeq++;
    searchEls.input.value="";
    searchEls.clear.hidden=true;
    searchItems=[];
    searchEls.listbox.innerHTML="";
    setSearchStatus("");
    closeSearchPanel();
  }
  function openSearchPanel(){
    if(!searchEls) return;
    searchEls.panel.hidden=false;
    searchEls.input.setAttribute("aria-expanded","true");
    document.body.classList.add("search-open");
  }
  function closeSearchPanel(){
    if(!searchEls) return;
    searchEls.panel.hidden=true;
    searchEls.input.setAttribute("aria-expanded","false");
    searchEls.input.removeAttribute("aria-activedescendant");
    searchActiveIndex=-1;
    searchEls.listbox.querySelectorAll("[aria-selected=true]").forEach(el=>el.setAttribute("aria-selected","false"));
    document.body.classList.remove("search-open");
  }
  function setSearchStatus(message,state=""){
    if(!searchEls) return;
    searchEls.status.textContent=message||"";
    searchEls.status.dataset.state=state;
    searchEls.status.hidden=!message;
  }
  function setSearchActive(index){
    if(!searchEls) return;
    const options=searchEls.listbox.querySelectorAll("[role=option]");
    if(!options.length){ searchActiveIndex=-1; return; }
    const next=((index%options.length)+options.length)%options.length;
    options.forEach((el,i)=>el.setAttribute("aria-selected",i===next?"true":"false"));
    searchActiveIndex=next;
    searchEls.input.setAttribute("aria-activedescendant",options[next].id);
    options[next].scrollIntoView({ block:"nearest" });
  }
  function renderSearchResults(grouped,{ message="", state="" }={}){
    if(!searchEls) return;
    const places=grouped?.places||[];
    const venues=grouped?.venues||[];
    searchItems=[...places,...venues];
    searchActiveIndex=-1;
    searchEls.input.removeAttribute("aria-activedescendant");
    const listbox=searchEls.listbox;
    listbox.innerHTML="";
    let index=0;
    [["Places",places,"searchGroupPlaces"],["Venues",venues,"searchGroupVenues"]].forEach(([label,items,groupId])=>{
      if(!items.length) return;
      const group=document.createElement("div");
      group.className="search__group";
      group.setAttribute("role","group");
      group.setAttribute("aria-labelledby",groupId);
      const heading=document.createElement("div");
      heading.className="search__group-label";
      heading.id=groupId;
      heading.textContent=label;
      group.appendChild(heading);
      items.forEach((item)=>{
        const option=document.createElement("div");
        option.className=`search__option search__option--${item.kind}`;
        option.id=`searchOption${index}`;
        option.dataset.index=String(index);
        option.setAttribute("role","option");
        option.setAttribute("aria-selected","false");
        const main=document.createElement("span");
        main.className="search__option-main";
        main.textContent=item.mainText;
        option.appendChild(main);
        if(item.secondaryText){
          const secondary=document.createElement("span");
          secondary.className="search__option-secondary";
          secondary.textContent=item.secondaryText;
          option.appendChild(secondary);
        }
        group.appendChild(option);
        index++;
      });
      listbox.appendChild(group);
    });
    if(!searchItems.length&&!message){
      message="No matching suburbs, cities or venues.";
      state="empty";
    }
    setSearchStatus(message,state);
    openSearchPanel();
  }

  function onSearchInput(){
    const raw=searchEls.input.value;
    searchEls.clear.hidden=!raw;
    if(searchTimer){ clearTimeout(searchTimer); searchTimer=null; }
    const query=SearchCore.normaliseQuery(raw);
    if(query.length<SEARCH_MIN_CHARS){
      if(searchController){ searchController.abort(); searchController=null; }
      searchSeq++;
      searchItems=[];
      searchEls.listbox.innerHTML="";
      setSearchStatus("");
      closeSearchPanel();
      return;
    }
    searchTimer=setTimeout(()=>{ searchTimer=null; runSearch(query); },SEARCH_DEBOUNCE_MS);
  }
  function onSearchKeydown(event){
    const open=!searchEls.panel.hidden;
    switch(event.key){
      case "ArrowDown":
      case "ArrowUp":{
        if(!searchItems.length) return;
        event.preventDefault();
        if(!open) openSearchPanel();
        const step=event.key==="ArrowDown" ? 1 : -1;
        const start=searchActiveIndex<0 ? (step>0 ? -1 : 0) : searchActiveIndex;
        setSearchActive(start+step);
        return;
      }
      case "Home":
        if(open&&searchItems.length){ event.preventDefault(); setSearchActive(0); }
        return;
      case "End":
        if(open&&searchItems.length){ event.preventDefault(); setSearchActive(searchItems.length-1); }
        return;
      case "Enter":{
        event.preventDefault();
        if(open&&searchActiveIndex>=0&&searchItems[searchActiveIndex]){
          selectSearchResult(searchItems[searchActiveIndex]);
          return;
        }
        if(searchTimer){
          // Don't make the person wait out the debounce after pressing Enter.
          clearTimeout(searchTimer);
          searchTimer=null;
          const query=SearchCore.normaliseQuery(searchEls.input.value);
          if(query.length>=SEARCH_MIN_CHARS) runSearch(query);
          return;
        }
        if(open&&searchItems.length) selectSearchResult(searchItems[0]);
        return;
      }
      case "Escape":
        if(open){
          event.preventDefault();
          closeSearchPanel();
        } else if(searchEls.input.value){
          event.preventDefault();
          resetSearchInput();
        }
        return;
      default:
    }
  }

  function getSearchCacheCell(){
    const center=map?.getCenter?.();
    if(!center) return "none";
    return `${roundToGrid(center.lat(),SEARCH_CACHE_CELL_DEG)}:${roundToGrid(center.lng(),SEARCH_CACHE_CELL_DEG)}`;
  }
  // Bias (never restrict) predictions to what the map is showing.
  function getSearchLocationBias(){
    const bounds=map?.getBounds?.();
    if(!bounds) return null;
    const sw=bounds.getSouthWest();
    const ne=bounds.getNorthEast();
    const values=[sw.lat(),sw.lng(),ne.lat(),ne.lng()];
    if(!values.every(Number.isFinite)||sw.lat()>=ne.lat()) return null;
    return {
      rectangle:{
        low:{ latitude:Math.max(-90,sw.lat()), longitude:sw.lng() },
        high:{ latitude:Math.min(90,ne.lat()), longitude:ne.lng() }
      }
    };
  }
  async function fetchSearchAutocomplete(query,signal){
    const apiKey=getGoogleMapsApiKey();
    if(!apiKey) throw new Error("SEARCH_NO_API_KEY");
    const body={ input:query, languageCode:navigator.language||"en" };
    const bias=getSearchLocationBias();
    if(bias) body.locationBias=bias;
    searchAutocompleteCalls++;
    let resultCount=null;
    try{
      const response=await fetch(SEARCH_AUTOCOMPLETE_URL,{
        method:"POST",
        signal,
        headers:{
          "Content-Type":"application/json",
          "X-Goog-Api-Key":apiKey,
          "X-Goog-FieldMask":SEARCH_AUTOCOMPLETE_FIELD_MASK
        },
        body:JSON.stringify(body)
      });
      if(!response.ok) throw new Error(`SEARCH_AUTOCOMPLETE_HTTP_${response.status}`);
      const data=await response.json();
      const suggestions=Array.isArray(data?.suggestions) ? data.suggestions : [];
      resultCount=suggestions.length;
      return suggestions;
    } finally {
      // Logged for every request that left the browser, including ones cancelled
      // mid-flight (result_count null), because Google may still bill those.
      logPlacesApiCall({ callType:"search_autocomplete", billingTier:"autocomplete_request", resultCount, reason:"search_box" });
    }
  }
  // Fallback when Google is unavailable or the per-page cap is reached: Sunny's own venues by name.
  async function searchVenueDetailsByName(query){
    const sb=getVenueDetailsSupabase();
    if(!sb) return [];
    try{
      const { data, error }=await sb.from("venue_details")
        .select("place_id,name,city,qualification_status,outdoor_seating")
        .ilike("name",`%${SearchCore.escapeLike(query)}%`)
        .limit(SearchCore.MAX_PER_GROUP*2);
      if(error||!Array.isArray(data)) return [];
      return data
        .filter(row=>row?.name&&SearchCore.isListedVenueRow(row)&&!isGloballyExcludedVenue(row))
        .slice(0,SearchCore.MAX_PER_GROUP)
        .map(row=>({ kind:"venue", placeId:row.place_id, mainText:row.name, secondaryText:row.city||"", types:[], row }));
    } catch {
      return [];
    }
  }
  async function runSearch(query){
    if(!searchEls) return;
    const seq=++searchSeq;
    if(searchController){ searchController.abort(); searchController=null; }
    trackEvent("search_performed",{ query_length:query.length });
    const finish=(grouped,options)=>{
      if(seq!==searchSeq) return;
      renderSearchResults(grouped,options);
      if(!grouped.places.length&&!grouped.venues.length) trackEvent("search_no_results",{ query_length:query.length });
    };
    const cacheKey=`${query}|${getSearchCacheCell()}`;
    const cached=SearchCore.lruGet(searchAcCache,cacheKey,SEARCH_CACHE_TTL_MS);
    if(cached){
      finish(cached);
      return;
    }
    if(searchAutocompleteCalls>=SEARCH_MAX_AUTOCOMPLETE_CALLS){
      const venues=await searchVenueDetailsByName(query);
      finish({ places:[], venues },{ message:SEARCH_CAP_MESSAGE, state:"info" });
      return;
    }
    const controller=new AbortController();
    searchController=controller;
    if(!searchItems.length) setSearchStatus("Searching…","loading");
    openSearchPanel();
    try{
      const suggestions=await fetchSearchAutocomplete(query,controller.signal);
      if(seq!==searchSeq) return;
      const grouped=SearchCore.groupPredictions(suggestions);
      SearchCore.lruSet(searchAcCache,cacheKey,grouped);
      SearchCore.lruSave(SEARCH_AC_CACHE_KEY,searchAcCache,SEARCH_AC_CACHE_MAX);
      finish(grouped);
    } catch(err){
      if(controller.signal.aborted||seq!==searchSeq) return;
      if(DEV_PLACES_LOGGING) console.warn("[Search] autocomplete failed:",err);
      const venues=await searchVenueDetailsByName(query);
      finish({ places:[], venues },{
        message:venues.length ? "Search is limited right now. Showing Sunny venues only." : "Search isn’t available right now. Please try again.",
        state:"error"
      });
    } finally {
      if(searchController===controller) searchController=null;
    }
  }

  // Place Details (New) through the Maps SDK, cached by place_id + field mask.
  async function fetchSearchPlaceDetails(placeId,fields,billingTier){
    const cacheKey=`${placeId}|${fields.join(",")}`;
    const cached=SearchCore.lruGet(searchPlaceCache,cacheKey,SEARCH_CACHE_TTL_MS);
    if(cached) return cached;
    const { Place }=await google.maps.importLibrary("places");
    const place=new Place({ id:placeId });
    await place.fetchFields({ fields });
    logPlacesApiCall({ callType:"search_place_details", billingTier, placeId, reason:"search_box" });
    const location=place.location;
    const lat=typeof location?.lat==="function" ? location.lat() : location?.lat;
    const lng=typeof location?.lng==="function" ? location.lng() : location?.lng;
    if(!isValidCoord(lat,lng)) throw new Error("SEARCH_PLACE_NO_LOCATION");
    const result={ lat, lng };
    if(fields.includes("viewport")&&place.viewport){
      const viewport=typeof place.viewport.toJSON==="function" ? place.viewport.toJSON() : place.viewport;
      if(viewport&&[viewport.north,viewport.south,viewport.east,viewport.west].every(Number.isFinite)) result.viewport=viewport;
    }
    if(fields.includes("formattedAddress")) result.formattedAddress=place.formattedAddress||"";
    if(fields.includes("hasOutdoorSeating")){
      result.verified=true;
      result.outdoorSeating=typeof place.hasOutdoorSeating==="boolean" ? place.hasOutdoorSeating : null;
      result.servesBeer=typeof place.servesBeer==="boolean" ? place.servesBeer : null;
      result.servesWine=typeof place.servesWine==="boolean" ? place.servesWine : null;
      result.servesCocktails=typeof place.servesCocktails==="boolean" ? place.servesCocktails : null;
    }
    SearchCore.lruSet(searchPlaceCache,cacheKey,result);
    SearchCore.lruSave(SEARCH_PLACE_CACHE_KEY,searchPlaceCache,SEARCH_PLACE_CACHE_MAX);
    return result;
  }

  async function selectSearchResult(item){
    if(!item||!map) return;
    searchEls.input.value=item.mainText;
    searchEls.clear.hidden=false;
    if(searchTimer){ clearTimeout(searchTimer); searchTimer=null; }
    closeSearchPanel();
    searchEls.input.blur();
    hideSearchCard();
    try{
      if(item.kind==="geo") await selectGeoResult(item);
      else await selectVenueResult(item);
    } catch(err){
      if(DEV_PLACES_LOGGING) console.warn("[Search] select failed:",err);
      showAppToast("Couldn’t open that result. Please try again.");
    }
  }
  async function selectGeoResult(item){
    const details=await fetchSearchPlaceDetails(item.placeId,SEARCH_GEO_FIELDS,"essentials");
    hideVenueCard();
    // Moving the map is all that's needed: the existing "idle" listener runs the
    // normal venue-loading flow (and its cache) for the new area.
    if(details.viewport) map.fitBounds(details.viewport);
    else panToLocation(details.lat,details.lng,14);
    trackEvent("search_result_selected",{ result_type:"geo" });
  }

  // The map's venue-type rules (see fetchPlacesForBounds), applied to a prediction.
  function isEligibleSearchVenue(item){
    const types=(item.types||[]).map(type=>String(type).toLowerCase());
    const name=String(item.mainText||"").toLowerCase();
    if(isGloballyExcludedVenue({ name })) return false;
    const includeCafes=getIncludeCafes();
    const allowTypes=[...VENUE_ALLOW_TYPES,...(includeCafes?["cafe"]:[])];
    if(!types.some(type=>allowTypes.includes(type))) return false;
    const isPubOrBar=types.includes("bar")||types.includes("pub")||types.includes("night_club");
    const excludedHit=types.find(type=>VENUE_EXCLUDE_TYPES.includes(type));
    if(excludedHit&&!(excludedHit==="lodging"&&isPubOrBar)) return false;
    if(!isPubOrBar&&types.some(type=>EXCLUDED_PRIMARY_TYPES.has(type))) return false;
    if(VENUE_NAME_EXCLUSIONS.some(term=>name.includes(term))) return false;
    if(!includeCafes&&types.includes("cafe")&&!isPubOrBar) return false;
    return true;
  }
  async function lookupVenueDetailsRow(placeId){
    const sb=getVenueDetailsSupabase();
    if(!sb) return null;
    try{
      const { data, error }=await sb.from("venue_details")
        .select("place_id,name,city,qualification_status,outdoor_seating")
        .eq("place_id",placeId)
        .maybeSingle();
      return error ? null : (data||null);
    } catch {
      return null;
    }
  }
  // Where a listed venue is, without Google when possible: the in-memory venue
  // cache, then Sunny's own seating point (Dublin), then one Essentials call.
  async function resolveListedVenuePosition(placeId){
    const known=getVenueFromCacheByPlaceId(placeId);
    if(known) return { lat:known.lat, lng:known.lng, formattedAddress:known.address||"" };
    const sb=getVenueDetailsSupabase();
    if(sb){
      try{
        const { data }=await sb.from("venue_seating").select("seating_lat,seating_lng").eq("place_id",placeId).maybeSingle();
        if(data&&isValidCoord(data.seating_lat,data.seating_lng)) return { lat:data.seating_lat, lng:data.seating_lng, formattedAddress:"" };
      } catch { /* fall through to Google */ }
    }
    return fetchSearchPlaceDetails(placeId,SEARCH_VENUE_FIELDS,"essentials");
  }
  function focusMapOnVenue(lat,lng){
    map.panTo({ lat, lng });
    if((map.getZoom?.()||0)<16) map.setZoom(16);
  }
  // Standard pin and normal card, the same way openVenueFromSave does it.
  function openStandardVenue(item,position,{ name="", outdoorConfirmed=false }={}){
    let venue=allVenues?.[item.placeId];
    if(!venue||!isValidCoord(venue.lat,venue.lng)){
      const types=item.types||[];
      const venueName=name||item.mainText||"Unnamed";
      const address=item.secondaryText||position.formattedAddress||"";
      const tags={
        name:venueName,
        amenity:getAmenityFromTypes(types),
        types:types.join(","),
        vicinity:address,
        formatted_address:position.formattedAddress||"",
        outdoor_seating:outdoorConfirmed ? "yes" : ""
      };
      mergeVenues([{
        id:item.placeId,
        name:venueName,
        lat:position.lat,
        lng:position.lng,
        address,
        tags,
        primaryCategory:types.length ? getPrimaryCategory(types) : "",
        outdoorLikely:true,
        openingHours:null,
        hoursText:"",
        hasOutdoor:hasOutdoorHints(tags),
        photo:null,
        photos:[],
        source:"google"
      }]);
      venue=allVenues[item.placeId];
    }
    if(!venue) throw new Error("SEARCH_VENUE_NOT_MERGED");
    hideVenueCard();
    focusMapOnVenue(venue.lat,venue.lng);
    renderMarkers();
    openVenueId=venue.id;
    showVenueCard(venue);
  }
  async function shouldVerifySearchedVenue(placeId){
    if(searchVerifyCalls>=SEARCH_MAX_VERIFY_CALLS) return false;
    const sb=getVenueDetailsSupabase();
    if(!sb) return false;
    try{
      const { data, error }=await sb.rpc("should_verify_venue",{ p_place_id:placeId });
      return !error&&data===true;
    } catch {
      return false;
    }
  }
  async function selectVenueResult(item){
    const placeId=item.placeId;
    // 1. Supabase first: no Google call to find out whether Sunny lists this venue.
    const row=item.row||await lookupVenueDetailsRow(placeId);
    if(row&&SearchCore.isListedVenueRow(row)&&!isGloballyExcludedVenue({ name:row.name||item.mainText })){
      const position=await resolveListedVenuePosition(placeId);
      openStandardVenue(item,position,{ name:row.name||"", outdoorConfirmed:row.outdoor_seating===true });
      trackEvent("search_result_selected",{ result_type:"listed_venue" });
      return;
    }
    if(row){
      await showUnlistedVenue(item,{ reason:"not_displayed" });
      return;
    }
    // 2. Not in venue_details: does it meet Sunny's criteria (venue type + outdoor seating)?
    if(!isEligibleSearchVenue(item)){
      await showUnlistedVenue(item,{ reason:"type_not_eligible" });
      return;
    }
    if(getOutdoorLikely({ name:item.mainText })){
      // An outdoor keyword in the name is enough for the map, so it is enough here.
      const position=await fetchSearchPlaceDetails(placeId,SEARCH_VENUE_FIELDS,"essentials");
      openStandardVenue(item,position);
      trackEvent("search_result_selected",{ result_type:"listed_venue" });
      return;
    }
    const verifyCacheKey=`${placeId}|${SEARCH_VERIFY_FIELDS.join(",")}`;
    const alreadyVerified=!!SearchCore.lruGet(searchPlaceCache,verifyCacheKey,SEARCH_CACHE_TTL_MS);
    if(!alreadyVerified&&!(await shouldVerifySearchedVenue(placeId))){
      // Checked recently by someone else, or the per-page cap is used up.
      await showUnlistedVenue(item,{ reason:"outdoor_unverified" });
      return;
    }
    if(!alreadyVerified) searchVerifyCalls++;
    const checked=await fetchSearchPlaceDetails(placeId,SEARCH_VERIFY_FIELDS,"enterprise_plus_atmosphere");
    const qualificationStatus=qualifyVenueFromEnrichment(checked);
    if(qualificationStatus==="confirmed"){
      // Saved before the card opens so the card's own enrichment finds it and makes no
      // second call. fetched_at is set to the epoch so the card still fetches hours/photos.
      await saveVenueQualificationToSupabase(placeId,{
        name:item.mainText,
        fetched_at:new Date(0).toISOString(),
        qualification_status:qualificationStatus,
        ...Qualification.placeFacts(checked),
        last_enriched_at:new Date().toISOString(),
        enrichment_source:"places_api",
        discovery_source:"search"
      });
      openStandardVenue(item,checked,{ outdoorConfirmed:true });
      trackEvent("search_result_selected",{ result_type:"listed_venue", newly_verified:true });
      return;
    }
    await showUnlistedVenue(item,{
      reason:"outdoor_unverified",
      position:checked,
      googleCheck:alreadyVerified ? null : { outdoorSeating:checked.outdoorSeating }
    });
  }

  function recordVenueProspect({ placeId, name, reason, googleCheck=null }){
    if(!placeId||!name) return;
    if(searchProspectsRecorded.has(placeId)&&!googleCheck) return;
    searchProspectsRecorded.add(placeId);
    try{
      const sb=getVenueDetailsSupabase();
      if(!sb) return;
      sb.rpc("record_venue_prospect",{
        p_place_id:placeId,
        p_name:name,
        p_source:"search",
        p_reason:reason||"outdoor_unverified",
        p_google_checked:!!googleCheck,
        p_google_outdoor_seating:googleCheck ? (googleCheck.outdoorSeating??null) : null
      }).then(()=>{},()=>{});
    } catch { /* no-op */ }
  }
  function createSearchTempMarkerIcon(){
    return {
      path:"M0-48c-9.9 0-18 8.1-18 18 0 13.5 18 30 18 30s18-16.5 18-30c0-9.9-8.1-18-18-18z",
      fillColor:"#9ca3af",
      fillOpacity:1,
      strokeColor:"#4b5563",
      strokeWeight:1.5,
      scale:0.8
    };
  }
  function clearSearchTempMarker(){
    if(searchTempMarker){
      searchTempMarker.setMap(null);
      searchTempMarker=null;
    }
  }
  function ensureSearchCard(){
    if(searchCard) return searchCard;
    const container=document.createElement("div");
    container.id="search-card";
    container.className="venue-card venue-card--basic hidden";
    container.innerHTML=`
      <div class="venue-card__inner" role="region" aria-label="Venue from search">
        <div class="venue-card__handle"></div>
        <div class="venue-card__header">
          <div class="venue-card__title">
            <div class="venue-card__name"></div>
            <div class="venue-card__address"></div>
          </div>
          <div class="venue-card__header-actions">
            <button class="venue-card__close" type="button" aria-label="Close details">×</button>
          </div>
        </div>
        <div class="venue-card__badges">
          <span class="chip chip-muted">No known outdoor seating</span>
        </div>
        <div class="venue-card__note">Sunny doesn’t have outdoor seating details for this venue yet.</div>
        <div class="venue-card__actions">
          <a class="action" target="_blank" rel="noopener" data-action="google-maps">View on Google Maps</a>
        </div>
      </div>`;
    document.body.appendChild(container);
    searchCard={
      container,
      nameEl:container.querySelector(".venue-card__name"),
      addressEl:container.querySelector(".venue-card__address"),
      mapsLink:container.querySelector('[data-action="google-maps"]')
    };
    container.querySelector(".venue-card__close").addEventListener("click",()=>hideSearchCard());
    return searchCard;
  }
  function hideSearchCard(){
    clearSearchTempMarker();
    if(!searchCard) return;
    searchCard.container.classList.add("hidden");
    searchCard.container.classList.remove("show");
  }
  // Grey temporary pin and a basic card for a venue Sunny doesn't list. It never goes
  // through showVenueCard, so nothing is written to venue_details and no enrichment runs.
  async function showUnlistedVenue(item,{ reason="outdoor_unverified", position=null, googleCheck=null }={}){
    const details=position||await fetchSearchPlaceDetails(item.placeId,SEARCH_VENUE_FIELDS,"essentials");
    hideVenueCard();
    clearSearchTempMarker();
    searchTempMarker=new google.maps.Marker({
      position:{ lat:details.lat, lng:details.lng },
      map,
      icon:createSearchTempMarkerIcon(),
      title:item.mainText,
      zIndex:google.maps.Marker.MAX_ZINDEX+1
    });
    focusMapOnVenue(details.lat,details.lng);
    const card=ensureSearchCard();
    const address=details.formattedAddress||item.secondaryText||"";
    card.nameEl.textContent=item.mainText;
    card.addressEl.textContent=address;
    card.addressEl.classList.toggle("hidden",!address);
    card.mapsLink.href=`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(item.mainText)}&query_place_id=${encodeURIComponent(item.placeId)}`;
    card.container.classList.remove("hidden");
    requestAnimationFrame(()=>card.container.classList.add("show"));
    recordVenueProspect({ placeId:item.placeId, name:item.mainText, reason, googleCheck });
    trackEvent("search_result_selected",{ result_type:"unlisted_venue" });
  }

  async function boot(){
    pendingSharedCrawl=detectPendingSharedCrawl();
    requestUserLocationOnce();
    loadSearchAreaCache();
    const cached=loadLocal(VENUE_CACHE_KEY);
    if(cached&&typeof cached==="object"){
      const filtered=filterGloballyExcludedVenues(Object.values(cached),"local cache");
      allVenues=filtered.reduce((acc,venue)=>{
        if(venue?.id) acc[venue.id]=venue;
        return acc;
      },{});
    }
    favouritesList=loadFavourites();
    setFavourites(favouritesList,{ persist:false });
    savesList=loadSaves();
    setSaves(savesList,{ persist:false });
    setupMap();
    setupSearch();
    renderMarkers();
    if(MAP_UI.crawlFab) ensureCrawlFab();
    if(MAP_UI.savesFab) ensureSavesFab();
    ensureFavouritesFab();
    const pathMatch=window.location.pathname.match(/^\/c\/([^/]+)$/);
    if(pathMatch){
      window.alert("Resolving shared crawl… This short-link format needs the short-link service, which is not configured in this build.");
    }
    // Live crawl session join via /crawl/:code
    if(window.SunnyLiveCrawl){
      const liveCrawlCode=window.SunnyLiveCrawl.detectCrawlCode();
      if(liveCrawlCode){
        window.SunnyLiveCrawl.joinSession(liveCrawlCode, map);
        return;
      }
    }
    if(pendingSharedCrawl?.token){
      await loadSharedCrawlFromUrlToken(pendingSharedCrawl.token);
      return;
    }
    const params=new URLSearchParams(window.location.search);
    const crawlParam=params.get("crawl");
    if(crawlParam) await hydrateCrawlFromLink(crawlParam);
  }

  function runSharedCrawlCodecChecks(){
    if(!DEV_CRAWL_LOGGING||!window.pako) return;
    const samples=[
      { v:2, orderMode:"location", origin:{ lat:-32.9267, lng:151.7789 }, venues:[{ placeId:"abc", hangMinutes:45 }] },
      { v:2, orderMode:"sun", origin:{ placeId:"origin123" }, venues:[{ placeId:"x1", hangMinutes:30 },{ placeId:"x2", hangMinutes:60 }] },
      { v:2, startAt:new Date().toISOString(), orderMode:"location", origin:null, venues:[{ placeId:"z9", hangMinutes:15 }] }
    ];
    samples.forEach((sample,index)=>{
      const encoded=encodeCrawlToken(sample);
      const decoded=decodeCrawlToken(encoded);
      const same=JSON.stringify(decoded)===JSON.stringify(sample);
      if(!same){
        console.error("Shared crawl codec round-trip failed",{ index, sample, decoded });
      }
    });
    const sampleState={
      venues:[
        { id:"sample-a", hangMinutes:45 },
        { id:"sample-b", hangMinutes:30 },
        { id:"sample-c", hangMinutes:60 }
      ],
      origin:{ lat:-32.92, lng:151.77 },
      orderMode:"location",
      startAt:new Date()
    };
    const prev=crawlState;
    try{
      crawlState=sampleState;
      const payload=buildSkinnySharedCrawlPayload();
      const decoded=decodeCrawlToken(encodeCrawlToken(payload));
      const count=Array.isArray(decoded?.venues)?decoded.venues.length:0;
      if(count!==3){
        console.error("Shared crawl serialization sanity failed",{ decoded });
      }
    } finally {
      crawlState=prev;
    }
  }

  window.__sunnyDevRoundTripSharedCrawl=(state)=>{
    const previousState=crawlState;
    try{
      crawlState=state;
      const payload=buildSkinnySharedCrawlPayload();
      const encoded=encodeCrawlToken(payload);
      const decoded=decodeCrawlToken(encoded);
      const normalized=normalizeSkinnyPayload(decoded);
      const hydrated=normalized ? { venues: normalized.venues, orderMode: normalized.orderMode, origin: normalized.origin } : null;
      return {
        encodedLength: encoded?.length || 0,
        inputVenueCount: Array.isArray(state?.venues) ? state.venues.length : 0,
        outputVenueCount: normalized?.venues?.length || 0,
        orderMode: normalized?.orderMode || null,
        hasOrigin: !!normalized?.origin,
        ok: !!normalized && encoded===encodeCrawlToken(decoded)
      };
    } finally {
      crawlState=previousState;
    }
  };

  let domReady=false;
  let mapsReady=false;
  let hasBooted=false;
  function tryBoot(){
    if(hasBooted||!domReady||!mapsReady) return;
    hasBooted=true;
    runSharedCrawlCodecChecks();
    boot().catch((err)=>console.error("Boot failed",err));
  }
  window.__sunnyBoot=()=>{
    mapsReady=true;
    tryBoot();
  };
  window.addEventListener("pagehide",()=>{
    dismissAllSharedCrawlLoading("navigation");
    closeSharedCrawlInvite("navigation");
  });
  if(window.__sunnyMapsReady){
    mapsReady=true;
  }
  if(document.readyState==="loading"){
    document.addEventListener("DOMContentLoaded",()=>{
      setupHeaderMenu();
      domReady=true;
      tryBoot();
    });
  } else {
    setupHeaderMenu();
    domReady=true;
    tryBoot();
  }
})();
