#!/usr/bin/env node
'use strict';
// Zero-dependency batch importer for Stitch RGBA asset packs into AgentOffice:
//   - 50 furniture SVGs across 5 packs (10 standard slots each)
//   - 86 character sprite sheets across 5 character sets (15 poses @ 144x192 RGBA PNG)
//   - 86 skill VFX sheets (8-frame 1024x96 RGBA PNG strip per character)
//   - Validation via lib/appearance.js validatePng + optional dark-checkerboard QA contact sheets.
//
// Usage:
//   node scripts/import-stitch-packs.cjs <stitch-source-dir> [--qa-dir <dir>]

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { validatePng, POSES, FURNITURE_SLOTS } = require('../lib/appearance');

const REPO_ROOT = path.resolve(__dirname, '..');
const CHAR_SETS_DIR = path.join(REPO_ROOT, 'public', 'assets', 'character-sets');
const FURNITURE_DIR = path.join(REPO_ROOT, 'public', 'assets', 'furniture');

const CHAR_W = 144;
const CHAR_H = 192;
const VFX_FRAME_W = 128;
const VFX_FRAME_H = 96;
const VFX_FRAMES = 8;

// ---------- Pack manifests ----------
const SET_MANIFESTS = {
  kiemhiep:   { name: 'Kiếm hiệp',        license: 'AgentOffice (Stitch RGBA)' },
  tienhiep:   { name: 'Tiên hiệp',        license: 'AgentOffice (Stitch RGBA)' },
  dragonball: { name: 'Dragon Ball',      license: 'AgentOffice (Stitch RGBA)' },
  lf2:        { name: 'Little Fighter 2', license: 'AgentOffice (Stitch RGBA)' },
  remix:      { name: 'TFT Nhạc Hội',     license: 'AgentOffice (Stitch RGBA)' },
};

// ---------- Part 1: 50 Furniture SVGs (5 packs x 10 slots) ----------
const FURNITURE_MAP = {
  kiemhiep: {
    'chair-aud':       'chair_aud.svg_b_o_n',
    'desk-coord':      'desk_coord.svg_n_th_i_u_ph_i',
    'desk-dev':        'desk_dev.svg_n_th_t',
    'desk-dev-active': 'desk_dev_active.svg_n_th_t_active',
    'prop-bookshelf':  'prop_bookshelf.svg_k_b_k_p',
    'prop-plant':      'prop_plant.svg_ch_u_t_ng_bonsai',
    'prop-server':     'prop_server.svg_gi_binh_kh',
    'prop-sofa':       'prop_sofa.svg_tr_ng_k',
    'prop-table':      'prop_table.svg_b_n_tr_o',
    'prop-whiteboard': 'prop_whiteboard.svg_b_ng_c_o_th',
  },
  tienhiep: {
    'chair-aud':       'b_o_n_m_y_t_m',
    'desk-coord':      'n_th_ng_c_b_ch',
    'desk-dev':        'b_n_kinh_th',
    'desk-dev-active': 'b_n_kinh_th_active',
    'prop-bookshelf':  't_ng_kinh_c_c',
    'prop-plant':      'o_hoa_ti_n_th',
    'prop-server':     'l_h_ng_linh_kh',
    'prop-sofa':       'tr_ng_k_m_ng_c_nh',
    'prop-table':      'b_n_c_v_y_tr_sen',
    'prop-whiteboard': 'b_nh_phong_th_y_m_c',
  },
  dragonball: {
    'chair-aud':       'db_chair_aud.svg_m_t_p_tenkaichi',
    'desk-coord':      'db_desk_coord.svg_b_n_i_u_ph_i_capsule_corp',
    'desk-dev':        'db_desk_dev.svg_tr_m_l_m_vi_c_capsule_corp',
    'desk-dev-active': 'db_desk_dev_active.svg_tr_m_active_ki',
    'prop-bookshelf':  'db_prop_bookshelf.svg_t_vi_n_nang_hoi_poi',
    'prop-plant':      'db_prop_plant.svg_c_y_ajisa_namek',
    'prop-server':     'db_prop_server.svg_tr_ph_ng_tr_ng_l_c',
    'prop-sofa':       'db_prop_sofa.svg_gh_b_ng_kame_house',
    'prop-table':      'db_prop_table.svg_b_n_ng_c_r_ng_u_th_n',
    'prop-whiteboard': 'db_prop_whiteboard.svg_b_ng_u_tenkaichi',
  },
  lf2: {
    'chair-aud':       'gh_kh_n_i_coliseum',
    'desk-coord':      'b_n_tr_ng_t_i_i_h_i',
    'desk-dev':        'b_n_u_s',
    'desk-dev-active': 'b_n_u_s_active_mana',
    'prop-bookshelf':  't_b_k_p_chi_u_th_c_lf2',
    'prop-plant':      'b_i_c_y_r_ng_s_t',
    'prop-server':     'tr_n_ng_l_ng_b_ng_h_a',
    'prop-sofa':       'gh_ngh_u_tr_ng',
    'prop-table':      'b_n_th_ng_g_b_nh_s_a_h_i_m_u',
    'prop-whiteboard': 'b_ng_x_p_h_ng_u_tr_ng',
  },
  remix: {
    'chair-aud':       'gh_kh_n_i_nh_c_h_i',
    'desk-coord':      'b_n_dj_i_u_ph_i_s_n_kh_u',
    'desk-dev':        'b_n_mix_nh_c_synth',
    'desk-dev-active': 'b_n_mix_nh_c_prismatic_active',
    'prop-bookshelf':  'k_a_nh_c_k_v_t_ban_nh_c',
    'prop-plant':      'c_y_n_neon_festival',
    'prop-server':     'th_p_loa_bass_nh_s_ng',
    'prop-sofa':       'gh_b_ng_ph_ng_ch_backstage',
    'prop-table':      'b_n_n_c_t_ng_l_c_mic',
    'prop-whiteboard': 'b_ng_lineup_l_ch_di_n_tour',
  },
};

// ---------- Part 2: Sprite sheet layouts & character catalog (86 chars + 86 VFX) ----------
const POSE_MAP_KIEMHIEP = {
  idle: 0, back: 1, talk: 2, think: 3, interact: 4, cheer0: 5, cheer1: 6,
  walk0: 7, walk1: 8, walk2: 9, walk3: 10, walk4: 11, walk5: 12, walk6: 13, walk7: 14,
};

const POSE_MAP_5X3_NEW = {
  idle: 0, back: 1, cheer0: 2, cheer1: 3, talk: 4, think: 5, interact: 6,
  walk0: 7, walk1: 8, walk2: 9, walk3: 10, walk4: 11, walk5: 12, walk6: 13, walk7: 14,
};

const POSE_MAP_4X4_REMIX = {
  idle: 0,
  walk0: 1, walk1: 2, walk2: 3, walk3: 4, walk4: 5, walk5: 6, walk6: 7, walk7: 8,
  back: 9, talk: 10, think: 11, interact: 12, cheer0: 13, cheer1: 14,
};

// Dr. Mundo occupies all 16 cells of the 4x4 grid (extra walk/back-walk frame shifts cells 10..15 by +1).
const POSE_MAP_DR_MUNDO = {
  idle: 0,
  walk0: 4, walk1: 5, walk2: 8, walk3: 5, walk4: 4, walk5: 8, walk6: 5, walk7: 4,
  back: 10, talk: 11, think: 12, interact: 13, cheer0: 14, cheer1: 15,
};

// Proven walk-cycle overrides for the 14 kiemhiep sects (from slice-stitch-sprites.cjs).
const KIEMHIEP_WALK_OVERRIDES = {
  caibang:    [7, 8, 9, 11, 12, 13, 14, 8],
  thiennhan:  [7, 8, 9, 10, 12, 13, 14, 8],
  thienvuong: [9, 10, 13, 10, 9, 13, 10, 13],
  thieulam:   [8, 9, 10, 11, 12, 13, 9, 11],
  ngami:      [7, 9, 10, 11, 12, 13, 14, 10],
  thuyyen:    [8, 9, 10, 11, 12, 13, 14, 10],
  ngudoc:     [7, 8, 9, 10, 11, 12, 13, 9],
  hoason:     [7, 8, 9, 12, 13, 14, 8, 12],
  minhgiao:   [7, 8, 10, 11, 14, 8, 10, 11],
  tieudao:    [7, 8, 9, 13, 14, 8, 9, 13],
};

// Each entry: { id, sheet, vfx, customPoseMap?, cellCount? }
const CHARACTER_PACKS = {
  kiemhiep: {
    grid: [5, 3],
    poseMap: POSE_MAP_KIEMHIEP,
    chars: [
      { id: 'caibang',    sheet: 'c_i_bang_h_a_sprite_sheet',        vfx: 'h_ng_long_th_p_b_t_ch_ng_c_i_bang_h_a' },
      { id: 'comophai',   sheet: 'c_m_ph_i_sprite_sheet',            vfx: 'ng_c_n_ki_m_ph_p_c_m_ph_i' },
      { id: 'conlon',     sheet: 'c_n_l_n_th_sprite_sheet',          vfx: 'ng_o_tuy_t_ti_u_phong_c_n_l_n_th' },
      { id: 'duongmon',   sheet: 'ng_m_n_m_c_sprite_sheet',          vfx: 'b_o_v_l_hoa_ng_m_n_m_c' },
      { id: 'hoason',     sheet: 'hoa_s_n_ph_i_sprite_sheet',        vfx: 'c_c_c_u_ki_m_hoa_s_n_ph_i' },
      { id: 'minhgiao',   sheet: 'minh_gi_o_sprite_sheet',           vfx: 'th_nh_h_a_l_nh_minh_gi_o' },
      { id: 'ngami',      sheet: 'nga_mi_th_y_sprite_sheet',         vfx: 'ph_t_quang_ph_chi_u_nga_mi_th_y' },
      { id: 'ngudoc',     sheet: 'ng_c_gi_o_m_c_sprite_sheet',       vfx: 'v_n_c_th_c_t_m_ng_c_m_c' },
      { id: 'thiennhan',  sheet: 'thi_n_nh_n_gi_o_h_a_sprite_sheet', vfx: 'v_n_long_k_ch_thi_n_nh_n_h_a' },
      { id: 'thienvuong', sheet: 'thi_n_v_ng_bang_kim_sprite_sheet', vfx: 'truy_tinh_tr_c_nguy_t_thi_n_v_ng_kim' },
      { id: 'thieulam',   sheet: 'thi_u_l_m_kim_sprite_sheet',       vfx: 't_ma_giang_thi_u_l_m_kim' },
      { id: 'thuyyen',    sheet: 'th_y_y_n_m_n_th_y_sprite_sheet',   vfx: 'b_ng_t_m_ti_n_t_th_y_y_n_th_y' },
      { id: 'tieudao',    sheet: 'ti_u_dao_ph_i_sprite_sheet',       vfx: 'l_ng_ba_vi_b_ti_u_dao_ph_i' },
      { id: 'vodang',     sheet: 'v_ang_th_sprite_sheet',            vfx: 'v_n_ki_m_quy_t_ng_v_ang_th' },
    ],
  },
  tienhiep: {
    grid: [5, 3],
    poseMap: POSE_MAP_5X3_NEW,
    chars: [
      { id: 'daisuhuynh', sheet: 'i_s_huynh_sprite_sheet',       vfx: 'thanh_v_n_ki_m_kh_i_s_huynh_vfx' },
      { id: 'tieusumuoi', sheet: 'ti_u_s_mu_i_sprite_sheet',     vfx: 'o_hoa_tr_n_ti_u_s_mu_i_vfx' },
      { id: 'laoto',      sheet: 'l_o_t_sprite_sheet',           vfx: 'huy_n_thi_n_ch_n_ng_l_o_t_vfx' },
      { id: 'kiemtien',   sheet: 'ki_m_ti_n_sprite_sheet',       vfx: 'ti_n_ki_m_quy_t_ng_ki_m_ti_n_vfx' },
      { id: 'tinhquan',   sheet: 'tinh_qu_n_sprite_sheet',       vfx: 'tinh_h_b_c_ph_t_tinh_qu_n_vfx' },
      { id: 'mocvu',      sheet: 'm_c_v_sprite_sheet',           vfx: 'm_c_v_th_y_m_c_m_c_v_vfx' },
      { id: 'mongan',     sheet: 'm_ng_n_sprite_sheet',          vfx: 'm_ng_y_m_huy_n_c_nh_m_ng_n_vfx' },
      { id: 'holy',       sheet: 'h_ly_ng_n_n_m_sprite_sheet',   vfx: 'c_u_v_h_h_a_h_ly_vfx' },
      { id: 'davuong',    sheet: 'd_v_ng_sprite_sheet',          vfx: 'h_c_m_d_d_v_ng_vfx' },
      { id: 'hanhan',     sheet: 'h_nh_n_u_g_u_tr_c_sprite_sheet', vfx: 'g_u_tr_c_th_n_ch_ng_h_nh_n_vfx' },
    ],
  },
  dragonball: {
    grid: [5, 3],
    poseMap: POSE_MAP_5X3_NEW,
    chars: [
      { id: 'goku',      sheet: 'son_goku_sprite_sheet',           vfx: 'kamehameha_ch_ng_kh_lam' },
      { id: 'vegeta',    sheet: 'vegeta_sprite_sheet',             vfx: 'final_flash_tia_s_ng_ho_ng_kim' },
      { id: 'gohan',     sheet: 'super_saiyan_gohan_sprite_sheet', vfx: 'masenko_ma_thi_m_quang' },
      { id: 'trunks',    sheet: 'future_trunks_sprite_sheet',      vfx: 'burning_attack_h_a_k_ch_trunks' },
      { id: 'piccolo',   sheet: 'piccolo_sprite_sheet',            vfx: 'makankosappo_ma_qu_n_quang_s_t_ph_o' },
      { id: 'krillin',   sheet: 'krillin_sprite_sheet',            vfx: 'kienzan_a_kh_c_t_i' },
      { id: 'bulma',     sheet: 'bulma_sprite_sheet',              vfx: 'genki_dama_qu_c_u_nguy_n_kh' },
      { id: 'android18', sheet: 'android_18_sprite_sheet',         vfx: 'li_n_ho_n_kh_n_energy_blitz' },
      { id: 'frieza',    sheet: 'frieza_sprite_sheet',             vfx: 'death_beam_tia_t_th_n_frieza' },
      { id: 'beerus',    sheet: 'lord_beerus_sprite_sheet',        vfx: 'hakai_n_ng_l_ng_h_y_di_t' },
    ],
  },
  lf2: {
    grid: [5, 3],
    poseMap: POSE_MAP_5X3_NEW,
    chars: [
      { id: 'bandit',   sheet: 'bandit_sprite_sheet',   vfx: 'dash_tackle_bandit_xung_k_ch' },
      { id: 'bat',      sheet: 'bat_sprite_sheet',      vfx: 'bat_swarm_bat_huy_t_nh' },
      { id: 'davis',    sheet: 'davis_sprite_sheet',    vfx: 'dragon_palm_davis_r_ng_xanh' },
      { id: 'deep',     sheet: 'deep_sprite_sheet',     vfx: 'dashing_strafe_deep_ki_m_kh_lam' },
      { id: 'dennis',   sheet: 'dennis_sprite_sheet',   vfx: 'energy_chase_dennis_c_u_u_i_t_m' },
      { id: 'firen',    sheet: 'firen_sprite_sheet',    vfx: 'inferno_blaze_firen_h_a_c_u' },
      { id: 'firzen',   sheet: 'firzen_sprite_sheet',   vfx: 'arctic_volcano_firzen_b_ng_h_a_h_p_nh_t' },
      { id: 'freeze',   sheet: 'freeze_sprite_sheet',   vfx: 'ice_blast_freeze_b_ng_phong_lam' },
      { id: 'henry',    sheet: 'henry_sprite_sheet',    vfx: 'sonata_of_death_henry_s_ng_m_s_o' },
      { id: 'hunter',   sheet: 'hunter_sprite_sheet',   vfx: 'rapid_arrow_volley_hunter_m_a_t_n' },
      { id: 'jack',     sheet: 'jack_sprite_sheet',     vfx: 'energy_slash_jack_nh_t_ch_m_kh' },
      { id: 'john',     sheet: 'john_sprite_sheet',     vfx: 'energy_shield_disk_john_khi_n_kh' },
      { id: 'julian',   sheet: 'julian_sprite_sheet',   vfx: 'soul_bomb_julian_ma_c_u_h_c_m' },
      { id: 'justin',   sheet: 'justin_sprite_sheet',   vfx: 'wolf_blast_justin_h_c_m' },
      { id: 'knight',   sheet: 'knight_sprite_sheet',   vfx: 'holy_slash_knight_th_nh_quang' },
      { id: 'louis',    sheet: 'louis_sprite_sheet',    vfx: 'thunder_punch_louis_l_i_quy_n_v_ng' },
      { id: 'louisex',  sheet: 'louisex_sprite_sheet',  vfx: 'phoenix_palm_louisex_ph_ng_ho_ng' },
      { id: 'mark',     sheet: 'mark_sprite_sheet',     vfx: 'crash_punch_mark_thi_t_quy_n' },
      { id: 'monk',     sheet: 'monk_sprite_sheet',     vfx: 'shaolin_palm_monk_la_h_n_ch_ng' },
      { id: 'rudolf',   sheet: 'rudolf_sprite_sheet',   vfx: 'shuriken_smoke_rudolf_phi_ti_u' },
      { id: 'sorcerer', sheet: 'sorcerer_sprite_sheet', vfx: 'arcane_bolt_sorcerer_ma_ph_p' },
      { id: 'woody',    sheet: 'woody_sprite_sheet',    vfx: 'tiger_dash_woody_h_kh_lam' },
    ],
  },
  remix: {
    grid: [4, 4],
    poseMap: POSE_MAP_4X4_REMIX,
    chars: [
      { id: 'akali-kda',    sheet: 'akali_k_da_sprite_sheet',                       vfx: 'o_nh_pha_l_akali_k_da' },
      { id: 'akali-td',     sheet: 'akali_true_damage_sprite_sheet',                vfx: 'nh_p_i_u_graffiti_akali_true_damage' },
      { id: 'alistar',      sheet: 'alistar_country_sprite_sheet',                  vfx: 'chu_ng_b_ng_qu_alistar_country' },
      { id: 'amumu',        sheet: 'amumu_emo_sprite_sheet',                        vfx: 'n_c_m_t_emo_amumu' },
      { id: 'aphelios',     sheet: 'aphelios_heartsteel_sprite_sheet',              vfx: 'nguy_t_lu_n_s_n_kh_u_aphelios_heartsteel' },
      { id: 'bard',         sheet: 'bard_jazz_sprite_sheet',                        vfx: 'k_n_saxophone_jazz_bard' },
      { id: 'baron-nashor', sheet: 'baron_nashor_one_monster_band_7_sprite_sheet',  vfx: 's_ng_bass_h_kh_ng_baron_nashor' },
      { id: 'dr-mundo',     sheet: 'dr._mundo_record_mogul_sprite_sheet',           vfx: 'a_than_b_ch_kim_dr._mundo_record_mogul', customPoseMap: POSE_MAP_DR_MUNDO, cellCount: 16 },
      { id: 'garen',        sheet: 'garen_synthwave_sprite_sheet',                  vfx: 'ki_m_laser_80s_garen_synthwave' },
      { id: 'gwen',         sheet: 'gwen_melodic_heart_sprite_sheet',               vfx: 'k_o_c_t_giai_i_u_gwen_melodic_heart' },
      { id: 'illaoi',       sheet: 'illaoi_illbeats_sprite_sheet',                  vfx: 'x_c_tu_bass_illaoi_illbeats' },
      { id: 'jhin',         sheet: 'jhin_classical_sprite_sheet',                   vfx: 'giao_h_ng_c_i_n_jhin_classical' },
      { id: 'jinx',         sheet: 'jinx_ionic_spark_sprite_sheet',                 vfx: 't_n_l_a_tia_s_t_jinx_ionic_spark' },
      { id: 'malzahar',     sheet: 'malzahar_composer_sprite_sheet',                vfx: 'nh_c_tr_ng_h_kh_ng_malzahar_composer' },
      { id: 'mel',          sheet: 'mel_r_b_sprite_sheet',                          vfx: 'v_ng_h_o_quang_r_b_mel' },
      { id: 'miss-fortune', sheet: 'miss_fortune_8_bit_sprite_sheet',               vfx: 'm_a_n_8_bit_miss_fortune_8_bit' },
      { id: 'mordekaiser',  sheet: 'mordekaiser_pentakill_sprite_sheet',            vfx: 'tr_ng_ch_y_heavy_metal_mordekaiser_pentakill' },
      { id: 'nidalee',      sheet: 'nidalee_mariachi_sprite_sheet',                 vfx: 'n_guitar_mariachi_nidalee' },
      { id: 'nunu-willump', sheet: 'nunu_willump_disco_sprite_sheet',               vfx: 'c_u_g_ng_disco_nunu_willump' },
      { id: 'pyke',         sheet: 'pyke_rock_sprite_sheet',                        vfx: 'x_slash_heavy_rock_pyke' },
      { id: 'rakan',        sheet: 'rakan_boy_band_7_sprite_sheet',                 vfx: 'v_i_u_l_ng_v_rakan_boy_band' },
      { id: 'seraphine',    sheet: 'seraphine_superstar_sprite_sheet',              vfx: 's_n_kh_u_si_u_sao_seraphine' },
      { id: 'smeech',       sheet: 'smeech_7_sprite_sheet',                         vfx: 'vu_t_h_a_k_neon_smeech' },
      { id: 'sona',         sheet: 'sona_producer_7_sprite_sheet',                  vfx: 'crescendo_nh_c_h_i_sona_producer' },
      { id: 'taliyah',      sheet: 'taliyah_beach_pop_sprite_sheet',                vfx: 'l_t_s_ng_m_a_h_taliyah_beach_pop' },
      { id: 'teemo',        sheet: 'teemo_hyperpop_sprite_sheet',                   vfx: 'loa_ph_ng_thanh_hyperpop_teemo' },
      { id: 'twisted-fate', sheet: 'twisted_fate_tango_sprite_sheet',               vfx: 'b_i_tango_twisted_fate' },
      { id: 'vi',           sheet: 'vi_edm_sprite_sheet',                           vfx: 'c_m_bass_drop_vi_edm' },
      { id: 'xayah',        sheet: 'xayah_c_phong_gu_feng_sprite_sheet',            vfx: 'v_i_u_l_ng_ng_c_xayah_c_phong' },
      { id: 'zeri',         sheet: 'zeri_goth_sprite_sheet',                        vfx: 's_t_gothic_neon_zeri_goth' },
    ],
  },
};

// Explicit regions [x0, y0, x1, y1] (exclusive) for the 2 multi-row beam VFX sheets (1376x768).
const CUSTOM_VFX_BOXES = {
  // 3 rows: 4 orbs (row 0), 2 beams (row 1), impact + dissipation (row 2 right; skip duplicate beam at row 2 left)
  kamehameha_ch_ng_kh_lam: [
    [0, 0, 344, 252],
    [344, 0, 688, 252],
    [688, 0, 1032, 252],
    [1032, 0, 1376, 252],
    [0, 252, 688, 505],
    [688, 252, 1376, 505],
    [700, 505, 1045, 768],
    [1045, 505, 1376, 768],
  ],
  // 4 rows: 3 charge/spiral stages (row 0), 2 full beams (row 1), 2 bursts (row 2), 1 dissipation puff (row 3 left)
  makankosappo_ma_qu_n_quang_s_t_ph_o: [
    [0, 0, 340, 188],
    [340, 0, 740, 188],
    [740, 0, 1376, 188],
    [0, 188, 688, 376],
    [688, 188, 1376, 376],
    [0, 376, 688, 582],
    [688, 376, 1376, 582],
    [0, 582, 688, 768],
  ],
};

// ---------- Pure-Node PNG codec ----------
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data = Buffer.alloc(0)) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function decodePng(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('Input file is not a valid PNG');
  }
  let pos = 8, w = 0, h = 0, bitDepth = 0, colorType = 0;
  const idats = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idats.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth}, colorType=${colorType}`);
  }
  const raw = zlib.inflateSync(Buffer.concat(idats));
  const bpp = colorType === 6 ? 4 : 3;
  const stride = w * bpp;
  const rgba = new Uint8Array(w * h * 4);
  const prev = new Uint8Array(stride);
  const curr = new Uint8Array(stride);

  for (let y = 0; y < h; y++) {
    const rowOff = y * (stride + 1);
    const filter = raw[rowOff];
    for (let i = 0; i < stride; i++) {
      const x = raw[rowOff + 1 + i];
      const a = i >= bpp ? curr[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = x;
      if (filter === 1) v = (x + a) & 255;
      else if (filter === 2) v = (x + b) & 255;
      else if (filter === 3) v = (x + ((a + b) >> 1)) & 255;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        const pr = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
        v = (x + pr) & 255;
      }
      curr[i] = v;
    }
    for (let x = 0; x < w; x++) {
      const si = x * bpp;
      const di = (y * w + x) * 4;
      rgba[di] = curr[si];
      rgba[di + 1] = curr[si + 1];
      rgba[di + 2] = curr[si + 2];
      rgba[di + 3] = bpp === 4 ? curr[si + 3] : 255;
    }
    prev.set(curr);
  }
  return { w, h, rgba };
}

function encodePng(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // 8-bit
  ihdr[9] = 6; // RGBA
  const stride = w * 4;
  const raw = Buffer.alloc(h * (1 + stride));
  for (let y = 0; y < h; y++) {
    const ro = y * (1 + stride);
    raw[ro] = 1; // Sub filter
    const srcOff = y * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? rgba[srcOff + i - 4] : 0;
      raw[ro + 1 + i] = (rgba[srcOff + i] - a) & 255;
    }
  }
  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([PNG_SIG, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND')]);
}

// ---------- Resampling helper (premultiplied area-average) ----------
function blitResampled(src, dst, dstW, offX, offY, targetW, targetH) {
  const scaleX = targetW / src.w;
  const scaleY = targetH / src.h;
  const invX = 1 / scaleX;
  const invY = 1 / scaleY;

  for (let dy = 0; dy < targetH; dy++) {
    const sy0 = dy * invY;
    const sy1 = Math.min(src.h, (dy + 1) * invY);
    const iy0 = Math.floor(sy0);
    const iy1 = Math.min(src.h - 1, Math.floor(sy1 - 1e-6));
    for (let dx = 0; dx < targetW; dx++) {
      const sx0 = dx * invX;
      const sx1 = Math.min(src.w, (dx + 1) * invX);
      const ix0 = Math.floor(sx0);
      const ix1 = Math.min(src.w - 1, Math.floor(sx1 - 1e-6));

      let pr = 0, pg = 0, pb = 0, pa = 0, area = 0;
      for (let sy = iy0; sy <= iy1; sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        for (let sx = ix0; sx <= ix1; sx++) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          const weight = wx * wy;
          const si = (sy * src.w + sx) * 4;
          const a = src.rgba[si + 3] / 255;
          pr += src.rgba[si] * a * weight;
          pg += src.rgba[si + 1] * a * weight;
          pb += src.rgba[si + 2] * a * weight;
          pa += a * weight;
          area += weight;
        }
      }
      if (area > 0 && pa > 1e-4) {
        const aOut = pa / area;
        const di = ((offY + dy) * dstW + (offX + dx)) * 4;
        dst[di]     = Math.max(0, Math.min(255, Math.round(pr / pa)));
        dst[di + 1] = Math.max(0, Math.min(255, Math.round(pg / pa)));
        dst[di + 2] = Math.max(0, Math.min(255, Math.round(pb / pa)));
        dst[di + 3] = Math.max(0, Math.min(255, Math.round(aOut * 255)));
      }
    }
  }
}

// ---------- Cell-guided 2D connected-component extraction (native RGBA alpha) ----------
function extractCellsGuided(w, h, rgba, cols, rows, cellCount = 15) {
  const vis = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  const cellW = w / cols;
  const cellH = h / rows;

  const buckets = Array.from({ length: cellCount }, () => ({
    pixels: [], x0: w, y0: h, x1: -1, y1: -1,
  }));

  const addPixel = (cellIdx, p) => {
    const b = buckets[cellIdx];
    const px = p % w;
    const py = (p / w) | 0;
    b.pixels.push(p);
    if (px < b.x0) b.x0 = px;
    if (px > b.x1) b.x1 = px;
    if (py < b.y0) b.y0 = py;
    if (py > b.y1) b.y1 = py;
  };

  const cellIndexAt = (x, y) => {
    const c = Math.max(0, Math.min(cols - 1, Math.floor(x / cellW)));
    const r = Math.max(0, Math.min(rows - 1, Math.floor(y / cellH)));
    return r * cols + c;
  };

  const comps = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (vis[start] || rgba[start * 4 + 3] === 0) continue;
      let head = 0, tail = 0;
      vis[start] = 1;
      queue[tail++] = start;
      let x0 = x, x1 = x, y0 = y, y1 = y;
      let sumX = 0, sumY = 0, sumW = 0;
      const pixels = [];
      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % w;
        const cy = (cur / w) | 0;
        const a = rgba[cur * 4 + 3];
        pixels.push(cur);
        sumX += cx * a;
        sumY += cy * a;
        sumW += a;
        if (cx < x0) x0 = cx;
        if (cx > x1) x1 = cx;
        if (cy < y0) y0 = cy;
        if (cy > y1) y1 = cy;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = cx + dx;
            if (nx < 0 || nx >= w) continue;
            const ni = ny * w + nx;
            if (!vis[ni] && rgba[ni * 4 + 3] > 0) {
              vis[ni] = 1;
              queue[tail++] = ni;
            }
          }
        }
      }
      if (pixels.length < 4) continue; // drop tiny alpha dust
      comps.push({
        pixels, x0, y0, x1, y1,
        cx: sumW > 0 ? sumX / sumW : (x0 + x1) / 2,
        cy: sumW > 0 ? sumY / sumW : (y0 + y1) / 2,
      });
    }
  }

  for (const comp of comps) {
    const bw = comp.x1 - comp.x0 + 1;
    const bh = comp.y1 - comp.y0 + 1;
    // If two neighboring sprites accidentally touched via faint AA pixels, split strictly by grid cell.
    if (bw > cellW * 1.35 || bh > cellH * 1.35) {
      for (const p of comp.pixels) {
        const px = p % w;
        const py = (p / w) | 0;
        let idx = cellIndexAt(px, py);
        if (idx >= cellCount) idx = cellCount - 1;
        addPixel(idx, p);
      }
    } else {
      let idx = cellIndexAt(comp.cx, comp.cy);
      if (idx >= cellCount) {
        // Detached particle drifted into empty cell 15: attach to nearest occupied cell center.
        let best = 0, bestD = Infinity;
        for (let i = 0; i < cellCount; i++) {
          const cc = ((i % cols) + 0.5) * cellW;
          const cr = (Math.floor(i / cols) + 0.5) * cellH;
          const d = (comp.cx - cc) ** 2 + (comp.cy - cr) ** 2;
          if (d < bestD) { bestD = d; best = i; }
        }
        idx = best;
      }
      for (const p of comp.pixels) addPixel(idx, p);
    }
  }

  return buckets.map((b, i) => {
    if (b.pixels.length === 0) {
      throw new Error(`Cell ${i} is empty after extraction`);
    }
    const cw = b.x1 - b.x0 + 1;
    const ch = b.y1 - b.y0 + 1;
    const buf = new Uint8Array(cw * ch * 4);
    let footSumX = 0, footWeight = 0;
    const footTop = b.y0 + Math.floor(ch * 0.65);
    for (const p of b.pixels) {
      const px = p % w;
      const py = (p / w) | 0;
      const si = p * 4;
      const di = ((py - b.y0) * cw + (px - b.x0)) * 4;
      buf[di]     = rgba[si];
      buf[di + 1] = rgba[si + 1];
      buf[di + 2] = rgba[si + 2];
      buf[di + 3] = rgba[si + 3];
      if (py >= footTop) {
        const a = rgba[si + 3];
        footSumX += (px - b.x0) * a;
        footWeight += a;
      }
    }
    const footCx = footWeight > 0 ? footSumX / footWeight : cw / 2;
    return { w: cw, h: ch, rgba: buf, footCx };
  });
}

function renderCharacterCell(cell, outW, outH, baseScale, padBottom = 3, padSide = 2) {
  const maxW = outW - padSide * 2;
  const maxH = outH - padBottom - 4;
  const scale = Math.min(baseScale, maxW / cell.w, maxH / cell.h);
  const dstW = Math.max(1, Math.round(cell.w * scale));
  const dstH = Math.max(1, Math.round(cell.h * scale));

  const scaledFootCx = cell.footCx * scale;
  let offX = Math.round(outW / 2 - scaledFootCx);
  offX = Math.max(padSide, Math.min(outW - padSide - dstW, offX));
  const offY = outH - padBottom - dstH;

  const out = new Uint8Array(outW * outH * 4);
  blitResampled(cell, out, outW, offX, offY, dstW, dstH);
  return out;
}

function processCharacter(srcRoot, setId, charDef, packCfg) {
  const sheetFile = path.join(srcRoot, charDef.sheet, 'screen.png');
  const { w, h, rgba } = decodePng(fs.readFileSync(sheetFile));
  const [cols, rows] = packCfg.grid;
  const cellCount = charDef.cellCount || 15;
  const cells = extractCellsGuided(w, h, rgba, cols, rows, cellCount);

  const poseMap = { ...(charDef.customPoseMap || packCfg.poseMap) };
  if (setId === 'kiemhiep' && KIEMHIEP_WALK_OVERRIDES[charDef.id]) {
    KIEMHIEP_WALK_OVERRIDES[charDef.id].forEach((cellIdx, i) => {
      poseMap[`walk${i}`] = cellIdx;
    });
  }

  // Uniform body scale across poses using median height, tempered by median walk width.
  const coreIndices = [poseMap.idle, poseMap.back, poseMap.talk, poseMap.think, poseMap.walk0, poseMap.walk2, poseMap.walk4];
  const sampleHeights = coreIndices.map(i => cells[i].h).sort((a, b) => a - b);
  const medianH = sampleHeights[Math.floor(sampleHeights.length / 2)];
  const walkWidths = [0, 1, 2, 3, 4, 5, 6, 7].map(i => cells[poseMap[`walk${i}`]].w).sort((a, b) => a - b);
  const medianWalkW = walkWidths[Math.floor(walkWidths.length / 2)];
  const targetH = Math.round(CHAR_H * 0.85);
  const baseScale = Math.min(targetH / medianH, ((CHAR_W - 4) / medianWalkW) * 1.12);

  const outDir = path.join(CHAR_SETS_DIR, setId, charDef.id);
  fs.mkdirSync(outDir, { recursive: true });
  const rendered = {};
  for (const pose of POSES) {
    const cellIdx = poseMap[pose];
    const canvas = renderCharacterCell(cells[cellIdx], CHAR_W, CHAR_H, baseScale, 3, 2);
    const pngBuf = encodePng(CHAR_W, CHAR_H, canvas);
    const check = validatePng(pngBuf);
    if (!check.ok || check.width !== CHAR_W || check.height !== CHAR_H) {
      throw new Error(`validatePng failed for ${setId}/${charDef.id}/${pose}.png: ${JSON.stringify(check)}`);
    }
    fs.writeFileSync(path.join(outDir, `${pose}.png`), pngBuf);
    rendered[pose] = canvas;
  }
  return rendered;
}

// ---------- Part 3: VFX 8-frame strip (1024 x 96) ----------
function cropRegionTight(w, h, rgba, x0, y0, x1, y1) {
  let minX = x1, minY = y1, maxX = x0 - 1, maxY = y0 - 1;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (rgba[(y * w + x) * 4 + 3] > 6) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    return { w: 1, h: 1, rgba: new Uint8Array(4), empty: true };
  }
  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  const buf = new Uint8Array(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    const srcStart = ((minY + y) * w + minX) * 4;
    buf.set(rgba.subarray(srcStart, srcStart + cw * 4), y * cw * 4);
  }
  return { w: cw, h: ch, rgba: buf, empty: false };
}

function processVfx(srcRoot, setId, charDef) {
  const vfxFile = path.join(srcRoot, charDef.vfx, 'screen.png');
  const { w, h, rgba } = decodePng(fs.readFileSync(vfxFile));

  let boxes = CUSTOM_VFX_BOXES[charDef.vfx];
  const isCustomMultiRow = Boolean(boxes);
  if (!boxes) {
    // Standard 4x2 grid (344 x 384 per cell on 1376 x 768 sheets).
    boxes = [];
    const cw = Math.floor(w / 4);
    const ch = Math.floor(h / 2);
    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 4; c++) {
        boxes.push([c * cw, r * ch, c === 3 ? w : (c + 1) * cw, r === 1 ? h : (r + 1) * ch]);
      }
    }
  }

  const frames = boxes.map(([x0, y0, x1, y1]) => cropRegionTight(w, h, rgba, x0, y0, x1, y1));
  const pad = 2;
  const maxFitW = VFX_FRAME_W - pad * 2;
  const maxFitH = VFX_FRAME_H - pad * 2;

  let maxW = 1, maxH = 1;
  for (const f of frames) {
    if (!f.empty) {
      if (f.w > maxW) maxW = f.w;
      if (f.h > maxH) maxH = f.h;
    }
  }

  // Uniform scale preserves charge -> burst size growth; for multi-row wide beams, cap by maxH so orbs stay crisp.
  const sharedScale = isCustomMultiRow
    ? maxFitH / maxH
    : Math.min(maxFitW / maxW, maxFitH / maxH);

  const stripW = VFX_FRAME_W * VFX_FRAMES;
  const stripH = VFX_FRAME_H;
  const strip = new Uint8Array(stripW * stripH * 4);

  for (let i = 0; i < VFX_FRAMES; i++) {
    const f = frames[i];
    if (f.empty) continue;
    const scale = Math.min(sharedScale, maxFitW / f.w, maxFitH / f.h);
    const dstW = Math.max(1, Math.round(f.w * scale));
    const dstH = Math.max(1, Math.round(f.h * scale));
    const offX = i * VFX_FRAME_W + Math.round((VFX_FRAME_W - dstW) / 2);
    const offY = Math.round((VFX_FRAME_H - dstH) / 2);
    blitResampled(f, strip, stripW, offX, offY, dstW, dstH);
  }

  const pngBuf = encodePng(stripW, stripH, strip);
  const outPath = path.join(CHAR_SETS_DIR, setId, charDef.id, 'vfx.png');
  fs.writeFileSync(outPath, pngBuf);
  return { strip, stripW, stripH, bytes: pngBuf.length };
}

// ---------- Part 1: Furniture SVG copy & verification ----------
function importFurniture(srcRoot) {
  let count = 0;
  for (const [packId, slots] of Object.entries(FURNITURE_MAP)) {
    const outDir = path.join(FURNITURE_DIR, packId);
    fs.mkdirSync(outDir, { recursive: true });
    for (const slot of FURNITURE_SLOTS) {
      const folder = slots[slot];
      if (!folder) throw new Error(`Missing furniture mapping for ${packId}/${slot}`);
      const srcFile = path.join(srcRoot, folder, 'screen.svg');
      if (!fs.existsSync(srcFile)) throw new Error(`Missing SVG source: ${srcFile}`);
      const content = fs.readFileSync(srcFile, 'utf8').trim();
      if (!content.startsWith('<svg') || !/viewBox="[^"]+"/.test(content)) {
        throw new Error(`Invalid SVG in ${srcFile}`);
      }
      fs.writeFileSync(path.join(outDir, `${slot}.svg`), content + '\n', 'utf8');
      count++;
    }
  }
  return count;
}

// ---------- QA contact sheets on dark checkerboard ----------
function makeCheckerboard(w, h) {
  const img = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dark = (((x >> 4) + (y >> 4)) & 1) === 0;
      const i = (y * w + x) * 4;
      img[i] = dark ? 34 : 48;
      img[i + 1] = dark ? 32 : 44;
      img[i + 2] = dark ? 44 : 58;
      img[i + 3] = 255;
    }
  }
  return img;
}

function compositeOver(dst, dstW, src, srcW, srcH, ox, oy) {
  for (let y = 0; y < srcH; y++) {
    for (let x = 0; x < srcW; x++) {
      const si = (y * srcW + x) * 4;
      const a = src[si + 3] / 255;
      if (a <= 0.001) continue;
      const di = ((oy + y) * dstW + (ox + x)) * 4;
      dst[di]     = Math.round(src[si] * a + dst[di] * (1 - a));
      dst[di + 1] = Math.round(src[si + 1] * a + dst[di + 1] * (1 - a));
      dst[di + 2] = Math.round(src[si + 2] * a + dst[di + 2] * (1 - a));
    }
  }
}

function writeCharQaSheet(samples, qaPath) {
  const poses = ['idle', 'back', 'talk', 'think', 'interact', 'cheer0', 'walk0', 'walk3'];
  const thumbW = CHAR_W / 2; // 72
  const thumbH = CHAR_H / 2; // 96
  const pad = 6;
  const W = poses.length * (thumbW + pad) + pad;
  const H = samples.length * (thumbH + pad) + pad;
  const img = makeCheckerboard(W, H);

  samples.forEach(({ rendered }, r) => {
    poses.forEach((pose, c) => {
      const src = rendered[pose];
      const thumb = new Uint8Array(thumbW * thumbH * 4);
      blitResampled({ w: CHAR_W, h: CHAR_H, rgba: src }, thumb, thumbW, 0, 0, thumbW, thumbH);
      compositeOver(img, W, thumb, thumbW, thumbH, pad + c * (thumbW + pad), pad + r * (thumbH + pad));
    });
  });

  fs.mkdirSync(path.dirname(qaPath), { recursive: true });
  fs.writeFileSync(qaPath, encodePng(W, H, img));
}

function writeVfxQaSheet(vfxSamples, qaPath) {
  const pad = 8;
  const stripW = VFX_FRAME_W * VFX_FRAMES;
  const stripH = VFX_FRAME_H;
  const W = stripW + pad * 2;
  const H = vfxSamples.length * (stripH + pad) + pad;
  const img = makeCheckerboard(W, H);

  vfxSamples.forEach(({ strip }, r) => {
    compositeOver(img, W, strip, stripW, stripH, pad, pad + r * (stripH + pad));
  });

  fs.mkdirSync(path.dirname(qaPath), { recursive: true });
  fs.writeFileSync(qaPath, encodePng(W, H, img));
}

// ---------- Main ----------
function main() {
  const args = process.argv.slice(2);
  if (args.length < 1) {
    console.error('Usage: node scripts/import-stitch-packs.cjs <stitch-source-dir> [--qa-dir <dir>]');
    process.exit(1);
  }
  const srcRoot = path.resolve(args[0]);
  let qaDir = null;
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--qa-dir' && args[i + 1]) qaDir = path.resolve(args[++i]);
  }

  const t0 = Date.now();
  console.log('1. Importing 50 furniture SVGs across 5 packs...');
  const furnCount = importFurniture(srcRoot);
  console.log(`   OK: ${furnCount} furniture SVGs copied and verified.`);

  console.log('2. Importing 86 characters (15 poses @ 144x192) & 86 VFX strips (1024x96)...');
  const charQaKeys = new Set([
    'kiemhiep/caibang', 'kiemhiep/ngami',
    'tienhiep/daisuhuynh', 'tienhiep/holy',
    'dragonball/goku', 'dragonball/vegeta',
    'lf2/davis', 'lf2/jack', 'lf2/firzen',
    'remix/akali-kda', 'remix/bard', 'remix/dr-mundo', 'remix/mordekaiser',
  ]);
  const vfxQaOrder = [
    'kiemhiep/caibang',
    'dragonball/goku',
    'lf2/davis',
    'remix/akali-kda',
    'tienhiep/daisuhuynh',
    'remix/mordekaiser',
  ];

  const charQaSamples = [];
  const vfxQaMap = new Map();
  let totalChars = 0;
  let totalPoses = 0;
  let totalVfx = 0;

  for (const [setId, packCfg] of Object.entries(CHARACTER_PACKS)) {
    const setDir = path.join(CHAR_SETS_DIR, setId);
    fs.mkdirSync(setDir, { recursive: true });
    fs.writeFileSync(
      path.join(setDir, 'manifest.json'),
      JSON.stringify(SET_MANIFESTS[setId], null, 2) + '\n',
      'utf8'
    );

    for (const charDef of packCfg.chars) {
      const key = `${setId}/${charDef.id}`;
      const rendered = processCharacter(srcRoot, setId, charDef, packCfg);
      const vfxRes = processVfx(srcRoot, setId, charDef);
      totalChars++;
      totalPoses += POSES.length;
      totalVfx++;

      if (charQaKeys.has(key)) charQaSamples.push({ key, rendered });
      if (vfxQaOrder.includes(key)) vfxQaMap.set(key, vfxRes);
    }
    console.log(`   OK: ${setId.padEnd(11)} -> ${packCfg.chars.length} chars (${packCfg.chars.length * POSES.length} poses + ${packCfg.chars.length} VFX)`);
  }

  if (qaDir) {
    console.log('3. Generating QA contact sheets...');
    const charQaPath = path.join(qaDir, 'qa-chars-sample.png');
    const vfxQaPath = path.join(qaDir, 'qa-vfx-sample.png');
    writeCharQaSheet(charQaSamples, charQaPath);
    writeVfxQaSheet(vfxQaOrder.map(k => vfxQaMap.get(k)), vfxQaPath);
    console.log(`   OK: ${charQaPath}`);
    console.log(`   OK: ${vfxQaPath}`);
  }

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`Done in ${elapsed}s: ${furnCount} SVGs, ${totalChars} chars, ${totalPoses} poses, ${totalVfx} VFX strips.`);
}

if (require.main === module) main();
module.exports = { FURNITURE_MAP, CHARACTER_PACKS, SET_MANIFESTS, decodePng, encodePng };
