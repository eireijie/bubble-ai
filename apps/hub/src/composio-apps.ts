/**
 * Every app Composio offers, by its toolkit slug: the pages listed in composio.dev/toolkits/sitemap.xml
 * on 2026-12-14 (2055 apps). An agent's "composio:<slug>" suggestion must be one of these, so
 * a made-up app never shows on a Connect card. Refresh by re-reading that sitemap.
 */
export const COMPOSIO_APPS: ReadonlySet<string> = new Set(
  `
0codekit 0xarchive 21st_mcp 3gppscout_mcp 44api 7shifts _1password _21risk _2chat _8090 _8x8_connect ably
abstract abuselpdb abyssale accredible_certificates accu_weather acculynx active_campaign active_merge
active_trail activitysmith_mcp acuity_scheduling ada adafruit_io addressfinder addresszen admakeai
adobe_marketing_agent_mcp adrapid adroll adtraction advizion_mcp adyntel aeroleads aeviamodeler_mcp affinda
affinity aftership agencyhandy_mcp agencyzoom agent37 agent_mail agentphone agentql agenty agile_crm agiled
agility_cms aginera_mcp aha ahrefs ai_ark ai_ml_api aikido aimfox aimtell airbridge_mcp aircall airops_mcp
airparser airtable airtop airwallex aistlabs_mcp aivoov aiwyn_tax_mcp akkrudata_mcp akta alchemy algodocs
algolia algomo_mcp alion all_images_ai allmodels alltrails_mcp alpaca alpha_vantage alpic_mcp alt_text_lab
altoviz alttext_ai amara amazing_marvin amazon_connect amazon_workspaces ambee ambient_weather ambiguous_mcp
amcards amplitude anakin_io anam_mcp anaplan anchor_browser android_texter announcekit_mcp annsa_mcp anonyflow
anrok anthropic_administrator any_db anyapi apaleo apexverify api2pdf api_bible api_labz api_ninjas api_sports
apiflash apiframe apify apilio apipie_ai apiverve apollo appcircle appdrag appfollow appointo apptivegrid
appveyor appwrite_mcp archive_org arcjet_mcp arena arize_ax artificial_analysis aryn asana ascora ashby
asin_data_api aspect_workforce assembled assemblyai astica_ai astro_docs_mcp async_interview atlaso_mcp
atlassian_mcp atlier_mcp attio audd audioscrape_mcp authyo autobound autom aviationstack aviato avoma aweber
aws_marketplace_mcp axiom_mcp ayhire_mcp ayrshare azure_blob_storage azure_devops azure_monitor_activity_log
backendless balancos_mcp bamboohr bankconv bannerbear bannerbite baremetrics bart basecamp baselinker baserow
basin bassethound_mcp beach_day_api beaconchain beaconstac beamer beatapi beatra_mcp beatview_mcp beehiiv
beeminder bench benchmark_email benzinga bestbuy betaseries_mcp better_proposals better_stack
betteranalyst_mcp bettercontact bexio bfl bidsketch big_data_cloud bigcommerce bigdata_com_mcp bigmailer bigml
bigpicture_io bika billingmart_mcp billsby bing_webmaster_tools bird_mcp bitbucket bitly bitquery bitwarden
blackbaud blackboard bland_ai blazemeter blindpay blipsmith_mcp blitz_api blocknative blooio bluebarry
bluebox_mcp bluefox_email bluemetal_mcp bluepillow boldsign bolna boloforms bolt_iot boltclaw_mcp bonsai
bookingmood booqable bootkey_mcp borneo botbaba botdog botmape botpenguin botpress botsonic botstar botster
bouncer bouncify box boxcompute_mcp boxhero brain_graph braintrust brandfetch brave_search braze bread_butter
breathehr breeze brevo brex brightdata brilliant_directories browseai browser_use browseract browserbase_mcp
browserbase_tool browserless bsc_designer btcpay_server bubble buddy_works buffer bug_recorder bugbug bugherd
bugsnag builder_io buildkite builtwith bulk_email_checker bulkpublish bunnycdn buzzsearch_mcp byte_plus_ark
byteforms cabinpanda cal calabrio_one calendarhero calendly callback24 callerapi callingly callonthego
callpage callrail camb_ai campaign_cleaner campayn candid_mcp canny canva canvas capsolver capsule_crm
captions capturekit capy carbon_voice_mcp carbone cardboard_mcp cardclan cardly carsxe carta cartesia
cashfree_payments_mcp castingwords cats cb_insights cdbx_mcp cdr_platform celesto_mcp celigo census_bureau
centralstationcrm ceramic cert_seal certifier certscore_mcp chameleon channel3 charla chartly chartmogul
chaser chatbotkit chatfai chatforma chatfuel_mcp chatwork check_cherry checkflow checkvist chmeetings cincopa
circleback_mcp circleci claid_ai clarify_mcp clarity_ai_mcp classmarker clay clearout clerkfield cleverreach
clickfunnels clickhouse clickmeeting clicksend clickup clientary clientify_mcp climatiq clockify cloro close
cloud_66 cloud_pdf cloudcart cloudconvert cloudflare cloudflare_api_key cloudflare_browser_rendering
cloudflare_docs_mcp cloudinary cloudinary_analysis_mcp cloudlayer cloudpress cloudsmith clover clueso_mcp
coassemble coda codacy codemagic codereadr cody cohere coinbase coinbase_agents_mcp coinbase_wallet_mcp
coingecko coinmarketcal coinranking college_football_data cometapi commcare commerce_layer commercializer_mcp
common_room_mcp company_url_finder companycam companyenrich compdf composio conductor configcat confluence
connecteam conqueror_mcp consensus constant_contact contactout contacts_plus content_studio contentdrips
contentful contentful_graphql contentmaschine_mcp contentsquare_mcp context7_mcp context_dev contractbook
control_d conversion_tools convertapi convex conveyor convolo_ai copper copyleaks coresignal corpoapi
corrently corridome_mcp corvio_mcp countdown_api coupa cradl_ai craft_mcp craftmypdf crawl4ai crawlbase
creatify_mcp creatomate creem crew_ai crisp cronfree_time_scheduler cronly crossprobe_mcp crowdin
crowdstrike_falcon crowterminal crunchbase crustdata csvbox cults curated currencyapi currencyscoop
currents_api cursor customerio customgpt customjs cutt_ly cve_now_mcp cypress_mcp d2lbrightspace dadata_ru
daffy daily dailybot dandex_mcp dart data247 databox databricks datadog dataforb2b dataforseo
datagalactica_mcp datagma datarobot datascope dayonelead_mcp daytona dbt_cloud deadline_funnel debitura
debounce decagon deepgram deepimage deepl_mcp deepseek deepwiki_mcp defillama delighted demio deployhq deputy
descope descript_mcp desktime details_mcp detrack deutero_mcp dev_cycle devin_mcp devolens devto dialmycalls
dialogflow_cx dialpad dice_mcp dictionary_api didit diffbot dify digicert digital_humani digital_ocean
digitalocean_mcp directiq discord discordbot disqus district_mcp dnsfilter docamatic dock_certs docker_hub
docmosis docnify docparser docraptor docsautomator docsbot_ai docsumo docugenerate documenso documentero
documint docupilot docupipe docupost docupotion docuseal docusign domotz_mcp donately donethat_mcp doppler
doppler_marketing_automation doppler_secretops dotsimple dovetail dpd2 draftable dreamstudio dribbble dripcel
dromo drop_to_cdn dropbox dropbox_sign dropcontact dropleads dryos_mcp dub dungeon_fighter_online duply
dynamic_mockups dynamics365 dynapictures dynatrace dynosend e2b eagle_doc earningsfeed_mcp
easy_email_verification ebay echtpost ecologi eden_ai edengen_mcp edgaze_mcp edrone_mcp educaplay_mcp
edworking egnyte elai elastic_email elasticsearch elead electricity_maps eledo elevenlabs elevenreader
elfsight_mcp elorus emailable emaillistverify emailoctopus emailvalidation emelia encodian endorsal
enforcedflow engage engage_platform enginemailer enhancv_mcp enigma enrich enrich_layer entelligence
eodhd_apis eonik_mcp epic_games equip_dash era_context_mcp eranol eraser_mcp erpnext esignatures
esignatures_io espocrm esputnik etermin etherscan etincel_mcp eulerpool evenium eventbrite eventee eventzilla
everbee_mcp everhour evermont_mcp eversign everway_mcp exa excalidraw_mcp excel exceptionless exist explorium
expo_mcp expofp extend_mcp extracta_ai extrovert fabeo_mcp facebook faceup fairing fairvalid fal_ai faraday
fathom feathery feedbear fellow_ai_mcp felt fenbs_mcp fever_mcp fiber fibery fidel_api fieldroutes figma
files_com filetopdf fillout_forms finage financial_datasets_ai financial_datasets_ai_mcp findip_mcp findymail
fineguide_mcp finerworks fingertip finlight finmei finmo finnhub finviz firebase fireberry firecrawl fireflies
fireworks_ai firmable firmao firstemployee_mcp firstmonday_mcp fish_audio fixer fixer_io flatfile fleetio
flexisign flightseatmap_mcp float flora_mcp flotiq flowiseai flowstep_mcp flutterwave fluxguard fly folk
follow_up_boss fomo forcemanager formbricks formcarry formcrafts formdesk formilla formsite fotor_mcp
foursquare frame_io_v4 frameo_mcp framer fraudlabs_pro fred freeagent freee freightby_mcp freshbooks freshdesk
freshsales freshservice frigade fullenrich fullpath fullstory fuseai fusedesk futureagi fynk gagelist gamma
gan_ai gatherup geekflare gemfury gemini gender_api genderapi_io genderize genfeed_mcp genter geoapify
geocodio geokeo get_transcribe getanyapi getdot getform gethandler_mcp getleads getperspective_mcp getprospect
getresponse gift_up gigasheet giphy gist gitbook_mcp gitea github gitlab givebutter gladia glasp gleap gleif
glen_mcp glide_mcp globalping gmail go_table go_to_training gocardless_mcp godaddy_mcp godial gofile gong
goodapi_plant_trees goodbits goody google_address_validation google_admin google_adsense google_analytics
google_apps_script google_business_profile google_chat google_classroom google_cloud_console
google_cloud_logging google_cloud_vision google_data_studio google_drive_activity google_maps google_merchant
google_search_console google_site_verification google_stitch google_tag_manager googleads googlebigquery
googlecalendar googlecontacts googledocs googledrive googleforms googlekeep googlemeet googlephotos
googlesheets googleslides googlesuper googletasks gorgias gorilladesk gosquared gptbots gradium grafana
grafana_cloud_mcp grafbase grain granola_mcp granted_mcp graphhopper greenhouse greptile_mcp greynoise
griptape grist grok groqcloud growthbook_mcp gtmetrix gumroad gusto habitica hackernews hackerrank_work hackmd
halopsa handwrite handwrytten happy_scribe harmonic harness harnessrouter harvest harvestapi harvey hashnode
headout heartbeat heights_platform helixdb hello_tracks helloleads help_scout help_spot helpdesk helpwise here
hevy hex hexclave heygen heyreach heyy heyzine hibob higgsfield highergov highlevel highlevel_agency
highlevel_location hireflix hitl hitpay hive hjarni hlr_lookup holded honcho honeybadger honeycomb_mcp
honeyhive hookdeck hostinger hotspotsystem housecall_pro hr_partner html_to_image htmlcss_to_image hub_planner
hubspot hugging_face humanitix humanloop hunter hydradb hypeauditor hyperbrowser hyperise hypotize hystruct
i_love_pdf ibm_x_force_exchange icons8 icypeas idealpostcodes identitycheck ideogram_mcp idrive_mcp
ignav_flights ignisign ilert imagekit_io imagerouter imagior imejis_io imgbb imgix imply_polaris inblog
incident_io infisical influxdb_cloud inistate insighto_ai inspo_mcp instagram instantly instatus intelliprint
intercom interzoid invalid_bounce invofox invopop inworld_ai ip2location ip2location_io ip2proxy ip2whois
ip_registry ipdata_co ipgeolocation ipinfo_io iplocate iqair_airvisual ironclad iterable iterate itm_platform
ixigo_mcp jam jentic_mcp jev jibble jigsawstack jinko jira jira_service_management job_search jobber jobnimbus
jogg_ai jotform jotform_sign judge_me jumpcloud junglescout just_one_api kadoa kaggle kahoot_mcp kajabi
kaleido kanban_tool kanbanize kapso kapwing_mcp keen_io keenable keiki_mcp kernel keyword keyzy kibana kick
kickbox kieai kintone kintone_rest kit kitt klarna klaviyo klazify klipfolio knack ko_fi kobotoolbox kommo
kommunicate konghq_mcp kontent_ai kore_ai kraken_io krea_mcp kroger kuliko_mcp kyvvu l2s labs64_netlicensing
labsmobile lagrowthmachine lakera_guard lambdatest landbot langbase langfuse laposta lark launch_darkly
lawmatics layerre lc_cx leadboxer leadfeeder leadiq leadmagic leadoku leadsforge leexi legal_data_hunter_mcp
leiga lemlist lemon_squeezy lessonspace letterly_mcp lettr lever leverly lexoffice lightspeed lilt_mcp
limadata line linear linguapop linguin_ai link_twin linkedin linkedin_ads linkhut linkly linkup linode linq
listclean listennotes livechat livesession livestorm_mcp llamaindex_mcp llm_api llmwhisperer lmnt lob lodgify
logfire_mcp logo_dev logrocket_mcp lokalise longbridge_mcp loomio loops_so lottiefiles_mcp loyverse lucid_mcp
lukka luma_labs lumify lunarcrush_mcp lusha lyzr magic_hour magic_patterns_mcp magicslides magnetic
mail_channels mail_up mailbluster mailboxlayer mailboxvalidator mailcheck mailchimp mailcoach maildroppa
mailercheck mailercloud mailerlite mailersend mailfloss mails_so mailslurp mailsoftly mailtrap mailvalid
mailveri maintainx make malwarebytes_mcp manus manyreach mapbox mapflow mapulus marcopolo_mcp marketstack
markup_ai mastra mathpix matterport maven maximem_mcp maxio meetgeek meister_task melo mem mem0 memberspot
memberstack membervault memelord merchantpro mercury_mcp mermaid_chart_mcp meshy metaads metabase metaphor
metatextai metricool_mcp metronome mezmo microsoft_365 microsoft_advertising microsoft_bookings
microsoft_clarity microsoft_copilot microsoft_dataverse microsoft_defender
microsoft_dynamics_365_business_central microsoft_entra_id microsoft_fabric microsoft_intune
microsoft_learn_mcp microsoft_planner microsoft_power_bi microsoft_powerpoint microsoft_purview
microsoft_sentinel microsoft_teams microsoft_todo microsoft_viva_engage microsoft_word midpage_mcp
mighty_networks mihu_ai millionphones mindbody minelead minerstat minimax mintlify mireye miro miru missive
mistral_ai mixcloud mixmax mixpanel mobbin mobile_text_alerts_mcp mocean moco modelry modem moderationapi
moltsets monday money_forward moneybird mongodb moonclerk moosend mopinion more_trees morgen_mcp
mosaic_motion_mcp mospi_mcp motherduck_mcp motion moz mrscraper msg91 muapi mural mux_mcp mx_technologies
mx_toolbox myemailverifier mymarky_mcp namsor nango nano_nets nanonets_ocr narwhal_api nasa nasdaq navan
needle neetoform neo4j neon nethunt_crm netlicensing netlify_mcp netsuite neuronwriter neutrino neverbounce
new_relic news_api newscatcher_mcp nextdns nextiva ngram ngrok niftyimages ninox nmbrs nmkr_studio nocodb
nocrm_io noloco northflank notebook_lm notion notra nozbe_teams npm nse_mcp ntfy nusii_proposals
nutrient_document_web_services_api nutshell nylas_mcp oboard ocean_io ocr_web_service ocrspace octagon_mcp
octen odata odoo ohdear_mcp oksign okzest ollama olostep omilia omnara omnisend one_drive onedesk onenote
onepage onesignal_rest_api onesignal_user_auth onesimpleapi onetapcheckin oneup onlyoffice_docspace onlysocial
open_exchange_rates open_fda open_register open_sea open_subtitles open_table openai openalex opencage
openfunnel_agent_primitives opengraph_io openlayer openperplex openrouter openseo_mcp openui openweather_api
openweb_ninja opik opik_mcp opn_form opper_mcp optimoroute orcid order_desk ordinal orgo orgx orshot osv
otter_ai_mcp outbound_dev outline outlook owl_protocol padlet_mcp page_vitals page_x pagerduty pandadoc
paperform paradym parallel parallel_task_mcp park_graph_mcp parma parse_bot parsehub parsera parseur parsio
parsio_io particl_mcp passcreator passslot past_dev paved paychasers payhere payhip paypal paystack pdf4me
pdf_api_io pdf_blocks pdf_co pdf_munk pdf_vector pdfgen pdfless pdfmonkey peaka peec_ai_mcp peerdom penpot
peopledatalabs perigon perplexityai persistiq persona personio pexels phantombuster phone_harness photoroom
phrase picnie picsart_mcp piggy pigment piloterr pilvio pinata pinecone pingbell pingdom pingone pinterest
pinterest_ads pipedrive pipeless pipeline_crm pitchbook pivot pixelbin_mcp pixverse placekey placid plaid
plain planetscale planly planyo_online_booking plasmic platerecognizer plisio plivo ploid pneumatic
pocketsmith podio pointagram polar polar_signals_mcp polyai polygon polygon_io polymarket_us polymer_co
poma_grill poof pophive_mcp popupsmart portant_mcp porter_mcp postal_data_api postalytics postgrid
postgrid_verify posthog_mcp postiz_mcp postman postmark postpone postwire predict_leads predicthq prerender
presenton pricemend printautopilot printful printify prisma prismic proabono process_street procfu
procore_company_admin procore_core procore_field_operations procore_financials procore_preconstruction
procore_project_documents procore_quality_safety procore_resource_management product_hunt productboard
productlane productnow_mcp project_bubble prompt_hub promptlayer promptmate_io proofly prospeo proxiedmail
pumble purechecker push_alert push_by_techulus pushbullet pushinator pushover pylon_mcp quaderno quickbooks
quickenrich quicknode_mcp quiltt quintadb quire quiverai quo qwilr radar rafflys ragic ragie railway raindrop
raisely ramp rawg_video_games_database razorpay rd_station_marketing re_amaze read_ai_mcp readwise_reader
realphonevalidation rebrandly recallai recraft recruitee recurly redcircle_api reddit reddit_ads
redirect_pizza referralrock refiner reloadly remarkety remote remote_retrieval remove_bg render renderform
rentman repairshopr replay_mcp replicate replo reply reply_io request_tracker resend resortlife_travel_mcp
resource_planner respond_io retable retailed retellai reteno retently rev rev_ai revolt rillet ritekit rize
rkvst roam roblox roboflow rocket_reach rocketadmin rocketlane rollbar rootly rosette_text_analytics route4me
rudderstack_transformation rulebricks runpod runta runway safetyculture sage_intacct salesflare salesforce
salesforce_agentforce salesforce_data_360 salesforce_service_cloud salesmate salesrobot sanity sap_ariba
sap_successfactors saperly satismeter saucelabs savvycal scale_ai scheduleonce schedulin_mcp schooldigger
scorecard_mcp scrape_do scrapecreators scrapegraph_ai scrapfly scrapingant scrapingbee scrapingdog
screenshot_api screenshot_fyi screenshotbase screenshotone screwtape scrubby se_ranking seam search1api
search_api searchapi_mcp searchatlas_mcp seat_geek seatable sec sec_api securitytrails seek_table segment
segmetrics sellfy_mcp seltz semanticscholar semrush send_pulse sendbird sendbird_ai_chabot sender sendfox
sendgrid sendlane sendloop sendspark sensibo sentfromai sentry seoptimer seqera sequenzy serpapi serpdog
serper serphouse serply serpstat_mcp serveravatar servicem8 servicenow servicetitan sevdesk seven_io
share_point sharepoint_graph shipday shipeasy_mcp shipengine shippo shipstation shodan shopify short_io
short_menu shortcut shorten_rest shortpixel shotlane shotstack shutterstock sideshow sidetracker sign_now
signa signalbase signaturely signeasy signl4 signpath signwell signwith_mcp similarweb_digitalrank_api
simla_com simple_analytics simple_localize simplekpi simplero simplesat simplescraper_mcp singularityapp_mcp
site24x7 siteleaf sitespeakai sixtyfour skyfire skyvern slack slackbot slazzer slidesgpt_mcp slite smarthr
smartlead smartproxy smartsheet smokeball smol_machines sms_alert smtp2go smtping smugmug snapchat snaprender
sncf snitcher_mcp snowflake snowflake_basic snyk softr solcast sophos_central soundcloud sourcegraph specific
specstream speechmatics spider splice_mcp splitwise spoki spondyr spotify spotlightr spreaker sprout_social
spydra square squarespace sslmate_cert_spotter_api stack_ai stack_exchange stackby stannp starcovery
starshipit starton statsig statuscake storeganise storerocket stormboard stormglass_io storyblok strale strava
streamtime stripe studio_by_ai21_labs stytch_mcp suitedash sumble suno_mcp supabase supabase_read_mcp supadata
superchat superhuman_docs_mcp supermemory supernova supersaas supportbee supportivekoala surecontact surf
surge survey_monkey survicate_mcp svix swaggerhub swarmsyncai sympla synthesia synthesize_bio_mcp synthflow_ai
taggun tailscale tako talenthr tally tapfiliate taskrabbit_mcp tatum_prediction_markets tave tavily taxjar
teamcamp teamleader teamwork telegram telnyx teltel templated templatefox temporal tenderlead test_app
textcortex textit textrazor thanks_io the_odds_api the_org thecompaniesapi theirstack thoughtspot_spotter_mcp
threads thunderphone_mcp ticket_tailor_mcp ticketdesk_mcp ticketmaster ticktick tidal tidb_cloud tidy tidycal
tiingo tik_hub tiktok tiktok_ads timecamp timelinesai timelink timely timetopost tinyfish tinypng tinyurl
tipalti tisane tldv todoist toggl toggl_track token_metrics tomba tomtom toneden toolfound_mcp topaz_labs
tpscheck trackdesk trackingmore transifex_mcp transloadit trello trellus_mcp trestle trigger_dev triggercmd
tripadvisor tripadvisor_content_api triple_whale tripo3d trivago_mcp true_list truthscan truvera tryfundable
turbot_pipes turso twelve_data twenty twilio twitter twittershots twocaptcha typecast typeform typefully
typless u301 uku unbounce_mcp unifi unione unipile unirateapi unisender uniswap_api universe unkey unleash
unsplash unstoppabledomains_mcp unstructured updown_io uplisting upload_post upload_to_url uploadcare
upstash_mcp uptimerobot urlscanio userflow userjot_mcp userlist uthana v0 valyu vantage_mcp vapi vaquill
vast_ai vectorshift veed_mcp velocify veo vercel vercel_ai_gateway verifi_email verifiedemail veriphone veryfi
vestaboard viator_mcp vibe vibe_prospecting_mcp video_db vidiq_mcp vies_api viewmax_mcp vimeo viral_loops
virkly virustotal visualping vlm_run voiceflow vonage_business_communications vtiger waboxapp wachete
waiverfile wakatime wanikani wati wealthnow weaviate_mcp web3_career webcrawlerapi webex webex_calling webflow
webpushr webscraper_io webshare_mcp webvizio weights_and_biases whatconverts whatsapp whautomate whimsical_mcp
whoisfreaks wild_apricot windsor_ai winston_ai wise wisepops wispr_flow_mcp wistia wit_ai withpica wix wiza
wolfram_alpha_api wonder_mcp wonderchat woodpecker_co woop_social wordpress_com words_into_music workable
workday workday_adaptive_planning workday_raas workiom workiz workos worksnaps world_news_api wp_maps wrike
writer wufoo x_mcp xata xero y_gy yandex ybug yellow_ai yelp ynab yousearch youtube youtube_transcript zelt
zendesk zenrows zenserp zep zeplin zernio_mcp zerobounce zettle zigpoll zillow_mcp zip zipir ziprecruiter_mcp
zixflow zoho zoho_analytics zoho_bigin zoho_billing zoho_bookings zoho_books zoho_bugtracker zoho_calendar
zoho_campaigns zoho_cliq zoho_creator zoho_desk zoho_expense zoho_forms zoho_fsm zoho_inventory zoho_invoice
zoho_mail zoho_meeting zoho_people zoho_projects zoho_recruit zoho_salesiq zoho_sheet zoho_sign zoho_survey
zoho_work_drive zoom zoom_chat zoom_contact_center zoom_phone zoominfo zotero zulip zylvie zyte_api
`
    .split(/\s+/)
    .filter(Boolean),
);

/** Names whose casing a slug can't give ("quickbooks" → "QuickBooks"), for when an agent leaves the name out. */
export const COMPOSIO_NAMES: Record<string, string> = {
  whatsapp: "WhatsApp", quickbooks: "QuickBooks", hubspot: "HubSpot", youtube: "YouTube", tiktok: "TikTok", linkedin: "LinkedIn",
  metaads: "Meta Ads", googleads: "Google Ads", googlesheets: "Google Sheets", googledocs: "Google Docs", googlecontacts: "Google Contacts",
  googletasks: "Google Tasks", googleanalytics: "Google Analytics", googleslides: "Google Slides", googlemeet: "Google Meet",
  mailchimp: "Mailchimp", woocommerce: "WooCommerce", clickup: "ClickUp", sendgrid: "SendGrid", pagerduty: "PagerDuty",
  surveymonkey: "SurveyMonkey", docusign: "DocuSign", openai: "OpenAI", paypal: "PayPal", wordpress: "WordPress", github: "GitHub",
  gitlab: "GitLab", bigcommerce: "BigCommerce", activecampaign: "ActiveCampaign", servicenow: "ServiceNow", onedrive: "OneDrive",
  outlook: "Outlook", one_drive: "OneDrive", microsoft_teams: "Microsoft Teams", youtube_music: "YouTube Music",
};
