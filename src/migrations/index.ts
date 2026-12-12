import * as migration_20260619_055511_phase_7_time_capsule from './20260619_055511_phase_7_time_capsule';
import * as migration_20260624_143753_add_user_role from './20260624_143753_add_user_role';
import * as migration_20260625_234308_travel_source_sections from './20260625_234308_travel_source_sections';
import * as migration_20260628_130305_member_profile_config from './20260628_130305_member_profile_config';
import * as migration_20260629_144118_add_travel_source_section_media from './20260629_144118_add_travel_source_section_media';
import * as migration_20260630_150145_travel_source_section_interactions from './20260630_150145_travel_source_section_interactions';
import * as migration_20260701_123939_add_travel_source_section_display_title_fields from './20260701_123939_add_travel_source_section_display_title_fields';
import * as migration_20260711_141901 from './20260711_141901';
import * as migration_20260715_073322_phase_17_add_travel_collections from './20260715_073322_phase_17_add_travel_collections';
import * as migration_20260715_094310_phase_17_expand_travel_memory_preservation from './20260715_094310_phase_17_expand_travel_memory_preservation';
import * as migration_20260716_045235_phase_17_align_travel_plan_sections from './20260716_045235_phase_17_align_travel_plan_sections';
import * as migration_20260716_091228_phase_17_align_travel_memory_sections from './20260716_091228_phase_17_align_travel_memory_sections';
import * as migration_20260716_094718_phase_17_add_travel_cutover_relationships from './20260716_094718_phase_17_add_travel_cutover_relationships';
import * as migration_20260717_121714_phase_17_secure_travel_data_api from './20260717_121714_phase_17_secure_travel_data_api';
import * as migration_20260719_025401 from './20260719_025401';
import * as migration_20260724_153813_phase_member_timeline_intro from './20260724_153813_phase_member_timeline_intro';
import * as migration_20260730_140837_phase_18_member_external_profile_url from './20260730_140837_phase_18_member_external_profile_url';
import * as migration_20260802_061812_phase_19_travel_memory_multi_page from './20260802_061812_phase_19_travel_memory_multi_page';
import * as migration_20260831_120000_phase_21_travel_memory_contract from './20260831_120000_phase_21_travel_memory_contract';
import * as migration_20260908_034257_add_travel_memory_day_hero_image from './20260908_034257_add_travel_memory_day_hero_image';
import * as migration_20260925_042448_issue140_dependency_upgrade from './20260925_042448_issue140_dependency_upgrade';
import * as migration_20260926_020144_issue140_media_object_key from './20260926_020144_issue140_media_object_key';
import * as migration_20261031_052622_issue180_optional_geo from './20261031_052622_issue180_optional_geo';
import * as migration_20261120_112809_family_media_key from './20261120_112809_family_media_key';
import * as migration_20261208_110105_photo_coordinates from './20261208_110105_photo_coordinates';

export const migrations = [
  {
    up: migration_20260619_055511_phase_7_time_capsule.up,
    down: migration_20260619_055511_phase_7_time_capsule.down,
    name: '20260619_055511_phase_7_time_capsule',
  },
  {
    up: migration_20260624_143753_add_user_role.up,
    down: migration_20260624_143753_add_user_role.down,
    name: '20260624_143753_add_user_role',
  },
  {
    up: migration_20260625_234308_travel_source_sections.up,
    down: migration_20260625_234308_travel_source_sections.down,
    name: '20260625_234308_travel_source_sections',
  },
  {
    up: migration_20260628_130305_member_profile_config.up,
    down: migration_20260628_130305_member_profile_config.down,
    name: '20260628_130305_member_profile_config',
  },
  {
    up: migration_20260629_144118_add_travel_source_section_media.up,
    down: migration_20260629_144118_add_travel_source_section_media.down,
    name: '20260629_144118_add_travel_source_section_media',
  },
  {
    up: migration_20260630_150145_travel_source_section_interactions.up,
    down: migration_20260630_150145_travel_source_section_interactions.down,
    name: '20260630_150145_travel_source_section_interactions',
  },
  {
    up: migration_20260701_123939_add_travel_source_section_display_title_fields.up,
    down: migration_20260701_123939_add_travel_source_section_display_title_fields.down,
    name: '20260701_123939_add_travel_source_section_display_title_fields',
  },
  {
    up: migration_20260711_141901.up,
    down: migration_20260711_141901.down,
    name: '20260711_141901',
  },
  {
    up: migration_20260715_073322_phase_17_add_travel_collections.up,
    down: migration_20260715_073322_phase_17_add_travel_collections.down,
    name: '20260715_073322_phase_17_add_travel_collections',
  },
  {
    up: migration_20260715_094310_phase_17_expand_travel_memory_preservation.up,
    down: migration_20260715_094310_phase_17_expand_travel_memory_preservation.down,
    name: '20260715_094310_phase_17_expand_travel_memory_preservation',
  },
  {
    up: migration_20260716_045235_phase_17_align_travel_plan_sections.up,
    down: migration_20260716_045235_phase_17_align_travel_plan_sections.down,
    name: '20260716_045235_phase_17_align_travel_plan_sections',
  },
  {
    up: migration_20260716_091228_phase_17_align_travel_memory_sections.up,
    down: migration_20260716_091228_phase_17_align_travel_memory_sections.down,
    name: '20260716_091228_phase_17_align_travel_memory_sections',
  },
  {
    up: migration_20260716_094718_phase_17_add_travel_cutover_relationships.up,
    down: migration_20260716_094718_phase_17_add_travel_cutover_relationships.down,
    name: '20260716_094718_phase_17_add_travel_cutover_relationships',
  },
  {
    up: migration_20260717_121714_phase_17_secure_travel_data_api.up,
    down: migration_20260717_121714_phase_17_secure_travel_data_api.down,
    name: '20260717_121714_phase_17_secure_travel_data_api',
  },
  {
    up: migration_20260719_025401.up,
    down: migration_20260719_025401.down,
    name: '20260719_025401',
  },
  {
    up: migration_20260724_153813_phase_member_timeline_intro.up,
    down: migration_20260724_153813_phase_member_timeline_intro.down,
    name: '20260724_153813_phase_member_timeline_intro',
  },
  {
    up: migration_20260730_140837_phase_18_member_external_profile_url.up,
    down: migration_20260730_140837_phase_18_member_external_profile_url.down,
    name: '20260730_140837_phase_18_member_external_profile_url',
  },
  {
    up: migration_20260802_061812_phase_19_travel_memory_multi_page.up,
    down: migration_20260802_061812_phase_19_travel_memory_multi_page.down,
    name: '20260802_061812_phase_19_travel_memory_multi_page',
  },
  {
    up: migration_20260831_120000_phase_21_travel_memory_contract.up,
    down: migration_20260831_120000_phase_21_travel_memory_contract.down,
    name: '20260831_120000_phase_21_travel_memory_contract',
  },
  {
    up: migration_20260908_034257_add_travel_memory_day_hero_image.up,
    down: migration_20260908_034257_add_travel_memory_day_hero_image.down,
    name: '20260908_034257_add_travel_memory_day_hero_image',
  },
  {
    up: migration_20260925_042448_issue140_dependency_upgrade.up,
    down: migration_20260925_042448_issue140_dependency_upgrade.down,
    name: '20260925_042448_issue140_dependency_upgrade',
  },
  {
    up: migration_20260926_020144_issue140_media_object_key.up,
    down: migration_20260926_020144_issue140_media_object_key.down,
    name: '20260926_020144_issue140_media_object_key',
  },
  {
    up: migration_20261031_052622_issue180_optional_geo.up,
    down: migration_20261031_052622_issue180_optional_geo.down,
    name: '20261031_052622_issue180_optional_geo',
  },
  {
    up: migration_20261120_112809_family_media_key.up,
    down: migration_20261120_112809_family_media_key.down,
    name: '20261120_112809_family_media_key',
  },
  {
    up: migration_20261208_110105_photo_coordinates.up,
    down: migration_20261208_110105_photo_coordinates.down,
    name: '20261208_110105_photo_coordinates'
  },
];
