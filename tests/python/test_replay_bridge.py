import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch
import tempfile
import hashlib
import json

bridge_path = Path(__file__).resolve().parents[2] / 'src/replay/python/replay_parser_bridge.py'
spec = importlib.util.spec_from_file_location('replay_bridge', bridge_path)
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)
from battle_results_schema import decode_battle_results

class ReplayIdentityTests(unittest.TestCase):
    def test_external_schema_requires_absolute_root_pinned_bytes_and_provenance(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict(bridge.os.environ, DWBOT_GAME_DATA_ROOT=directory):
            build = "13533378"
            folder = Path(directory) / build
            folder.mkdir()
            source = folder / "battle-results-constants.source.json"
            provenance = folder / "battle-results-constants.provenance.json"
            source.write_bytes(b'{}')
            digest = hashlib.sha256(source.read_bytes()).hexdigest()
            with patch.dict(bridge.EXACT_SCHEMA_SOURCE_SHA256, {build: digest}):
                provenance.write_text(json.dumps(dict(build=build, sha256=digest)), encoding="utf8")
                self.assertEqual(bridge.exact_schema_for_build(build), {})
                provenance.write_text('{}', encoding="utf8")
                with self.assertRaisesRegex(ValueError, "provenance"):
                    bridge.exact_schema_for_build(build)
                source.write_bytes(b'[]')
                with self.assertRaisesRegex(ValueError, "hash"):
                    bridge.exact_schema_for_build(build)
                bridge.os.environ["DWBOT_GAME_DATA_ROOT"] = "relative"
                with self.assertRaisesRegex(ValueError, "absolute"):
                    bridge.exact_schema_for_build(build)

    def test_arena_anchor_projection_contains_no_replay_score_or_identity_fields(self):
        result = bridge.arena_id_only_payload(
            {'arenaUniqueID': 123456789, 'own_db_id': 987654, 'own_private': {'credits': 500}},
            '0.1.4',
        )
        self.assertEqual(result, {
            'parser': {'name': 'wows-replay-parser', 'version': '0.1.4'},
            'arenaUniqueId': '123456789',
        })

    def test_arena_anchor_projection_rejects_absent_or_non_numeric_ids(self):
        for battle_results in ({}, {'arenaUniqueID': 'battle-123'}, {'arenaUniqueID': 0}):
            with self.assertRaises(ValueError):
                bridge.arena_id_only_payload(battle_results, '0.1.4')

    def test_organizer_identity_projection_contains_only_owner_and_arena(self):
        result = bridge.organizer_replay_identity_payload(
            {'arenaUniqueID': 123, 'accountDBID': 456, 'privateDataList': [{'damage': 17}]}, '0.1.4')
        self.assertEqual(result, {
            'parser': {'name': 'wows-replay-parser', 'version': '0.1.4'},
            'arenaUniqueId': '123', 'accountDbId': '456',
        })

    def test_organizer_identity_never_infers_owner_from_player_list(self):
        for owner in (None, 0, True, 'player', '1.2'):
            with self.assertRaises(ValueError):
                bridge.organizer_replay_identity_payload(
                    {'arenaUniqueID': 123, 'accountDBID': owner, 'playersPublicInfo': {'456': {}}}, '0.1.4')

    def test_organizer_occurrence_uses_result_time_and_rejects_map_mode_and_realm_conflicts(self):
        raw = {'arenaUniqueID': 123, 'accountDBID': 456}
        meta = {'mapName': 'spaces/41_Conquest', 'gameType': 'ClanBattle', 'gameMode': 7, 'dateTime': 'ignored'}
        base = {'map_name': meta['mapName'], 'meta': meta, 'common': {'start_dt': 1797556743, 'game_mode': 7}, 'realm': 'NA'}
        receipt = bridge.organizer_replay_occurrence_payload(raw, '0.1.4', **base)
        self.assertEqual(receipt['battleStartUtc'], '2026-12-18T01:19:03.000Z')
        self.assertEqual(receipt['realm'], 'NA')
        for conflict in ({'map_name': 'another-map'}, {'common': {'start_dt': 1797556743, 'game_mode': 8}}, {'realm': None}):
            with self.assertRaises(ValueError):
                bridge.organizer_replay_occurrence_payload(raw, '0.1.4', **(base | conflict))

    def test_reads_account_id_from_native_parser_stats(self):
        result = bridge.battle_results_json({'players': [{'stats': {'account_db_id': 123456}}]})
        self.assertEqual(result['players'][0]['accountDbId'], '123456')

    def test_missing_account_id_does_not_become_list_slot(self):
        result = bridge.battle_results_json({'players': [{'stats': {}}]})
        self.assertIsNone(result['players'][0]['accountDbId'])

    def test_dictionary_key_can_supply_account_id(self):
        result = bridge.battle_results_json({'players': {'123456': {'stats': {}}}})
        self.assertEqual(result['players'][0]['accountDbId'], '123456')


class RibbonSlotPresenceTests(unittest.TestCase):
    def test_explicit_zero_positive_and_missing_slots_are_distinct(self):
        raw = [None] * 484
        raw[481] = 0
        raw[483] = 7
        ribbons = bridge.ribbon_counts_from_raw(raw)
        self.assertEqual(ribbons["0"], 0)
        self.assertIsNone(ribbons["1"])
        self.assertEqual(ribbons["2"], 7)
        self.assertIsNone(ribbons["59"])

    def test_fallback_bridge_reads_raw_slots_without_calling_zero_default_helper(self):
        raw = [None] * 484
        raw[481] = 0
        raw[483] = 7
        def forbidden_helper():
            raise AssertionError("zero-default convenience method must not be called")
        result = bridge.battle_results_json({
            "common": {}, "players": [{"stats": {}, "extra": {}, "raw": raw, "ribbon_counts": forbidden_helper}],
            "own_db_id": 123456, "own_private": {},
        })
        ribbons = result["players"][0]["ribbonCounts"]
        self.assertEqual(ribbons["0"], 0)
        self.assertIsNone(ribbons["1"])
        self.assertEqual(ribbons["2"], 7)

    def test_absent_or_truncated_ribbon_tail_remains_missing(self):
        ribbons = bridge.ribbon_counts_from_raw([None] * 481)
        self.assertEqual(len(ribbons), 60)
        self.assertTrue(all(value is None for value in ribbons.values()))


class SyntheticDecoderTests(unittest.TestCase):
    def decoder_schema(self):
        # Synthetic fields deliberately place ribbon names away from legacy raw slots.
        fields = ['account_db_id', 'damage'] + [f'synthetic_field_{i}' for i in range(2, 550)]
        ribbons = {'0': 'RIBBON_MAIN_CALIBER', '1': 'RIBBON_TORPEDO', '2': 'RIBBON_BOMB',
                   '6': 'RIBBON_BURN', '8': 'RIBBON_CITADEL'}
        for offset, name in enumerate(ribbons.values()):
            fields[493 + offset] = name
        return {
            'VERSION': {'BUILD': 'synthetic-decoder'},
            'CLIENT_PUBLIC_RESULTS': fields,
            'RIBBONS': ribbons,
            'PLAYER_PRIVATE_RESULTS': ['init_economics', 'common_economics', 'subtotal_economics'],
            'INIT_ECONOMICS': ['synthetic_initial'],
            'COMMON_ECONOMICS': ['synthetic_common'],
            'SUBTOTAL_ECONOMICS': ['synthetic_subtotal'],
            'COMMON_RESULTS': ['synthetic_result'],
        }

    def test_decoder_preserves_negative_training_entities_without_participant_identity(self):
        schema = self.decoder_schema()
        public_names = schema['CLIENT_PUBLIC_RESULTS']
        players = {}
        for entity_id in (-268369920, 123456):
            values = [None] * len(public_names)
            values[public_names.index('account_db_id')] = entity_id
            values[public_names.index('damage')] = 10
            players[str(entity_id)] = values
        private_names = schema['PLAYER_PRIVATE_RESULTS']
        private = [None] * len(private_names)
        for field, schema_key in (('init_economics', 'INIT_ECONOMICS'), ('common_economics', 'COMMON_ECONOMICS'), ('subtotal_economics', 'SUBTOTAL_ECONOMICS')):
            private[private_names.index(field)] = [None] * len(schema[schema_key])
        common = [None] * len(schema['COMMON_RESULTS'])
        result = decode_battle_results({'playersPublicInfo': players, 'privateDataList': private, 'commonList': common, 'accountDBID': 123456}, schema, schema['VERSION']['BUILD'])
        bot = next(player for player in result['players'] if player['entityId'] == '-268369920')
        self.assertIsNone(bot['accountDbId'])
        self.assertEqual(bot['stats']['damage'], 10)
        self.assertEqual(len(result['players']), 2)

    def test_decoder_rejects_player_key_field_mismatch(self):
        schema = self.decoder_schema()
        public_names = schema['CLIENT_PUBLIC_RESULTS']
        values = [None] * len(public_names)
        values[public_names.index('account_db_id')] = 987654
        private_names = schema['PLAYER_PRIVATE_RESULTS']
        private = [None] * len(private_names)
        for field, schema_key in (('init_economics', 'INIT_ECONOMICS'), ('common_economics', 'COMMON_ECONOMICS'), ('subtotal_economics', 'SUBTOTAL_ECONOMICS')):
            private[private_names.index(field)] = [None] * len(schema[schema_key])
        common = [None] * len(schema['COMMON_RESULTS'])
        with self.assertRaisesRegex(ValueError, 'entity key and player field disagree'):
            decode_battle_results({'playersPublicInfo': {'123456': values}, 'privateDataList': private, 'commonList': common, 'accountDBID': 123456}, schema, schema['VERSION']['BUILD'])

    def decode_ribbon_sample(self, schema, values):
        fields = schema["CLIENT_PUBLIC_RESULTS"]
        raw_player = [None] * len(fields)
        raw_player[fields.index("account_db_id")] = 123456
        # Old positional slots are unrelated nonzero counters on the shifted build.
        for index in (481, 482, 487, 489):
            raw_player[index] = 91
        for name, value in values.items():
            raw_player[fields.index(name)] = value
        private_fields = schema["PLAYER_PRIVATE_RESULTS"]
        private = [None] * len(private_fields)
        for field, schema_key in (("init_economics", "INIT_ECONOMICS"), ("common_economics", "COMMON_ECONOMICS"), ("subtotal_economics", "SUBTOTAL_ECONOMICS")):
            private[private_fields.index(field)] = [None] * len(schema[schema_key])
        common = [None] * len(schema["COMMON_RESULTS"])
        decoded = decode_battle_results({"playersPublicInfo": {"123456": raw_player}, "privateDataList": private, "commonList": common, "accountDBID": 123456}, schema, schema["VERSION"]["BUILD"])
        return decoded["players"][0]["ribbonCounts"]

    def test_exact_decoder_uses_named_ribbons_instead_of_legacy_slots(self):
        schema = self.decoder_schema()
        ribbons = self.decode_ribbon_sample(schema, {
            "RIBBON_MAIN_CALIBER": 3, "RIBBON_TORPEDO": 0,
            "RIBBON_BURN": 7, "RIBBON_CITADEL": 2,
        })
        self.assertEqual(ribbons["0"], 3)
        self.assertEqual(ribbons["1"], 0)
        self.assertIsNone(ribbons["2"])
        self.assertEqual(ribbons["6"], 7)
        self.assertEqual(ribbons["8"], 2)
        self.assertIsNone(ribbons["59"])

    def test_exact_decoder_without_ribbon_map_does_not_guess_positions(self):
        schema = dict(self.decoder_schema())
        del schema["RIBBONS"]
        self.assertTrue(all(value is None for value in self.decode_ribbon_sample(schema, {}).values()))

    def test_exact_decoder_rejects_ambiguous_alias_and_unusable_counts(self):
        schema = dict(self.decoder_schema())
        schema["RIBBONS"] = dict(schema["RIBBONS"], **{"7": "RIBBON_BURN"})
        self.assertIsNone(self.decode_ribbon_sample(schema, {"RIBBON_BURN": 7})["6"])
        schema = self.decoder_schema()
        for value in (True, -1, 1.5, float("nan"), float("inf"), 2**53, 10**1000, "2"):
            with self.subTest(value=value):
                self.assertIsNone(self.decode_ribbon_sample(schema, {"RIBBON_CITADEL": value})["8"])


class ExactBuildDecoderTests(SyntheticDecoderTests):
    @classmethod
    def setUpClass(cls):
        reference_dir = bridge_path.parents[3] / 'data' / 'reference' / 'game-data' / '13533378'
        if not reference_dir.exists():
            raise unittest.SkipTest('Authorized exact-build 13533378 reference directory is absent; synthetic decoder tests still run.')
        # Missing files, bad hashes, or invalid provenance in an existing directory are failures.
        cls.reference_schema = bridge.exact_schema_for_build('13533378')
        if cls.reference_schema is None:
            raise AssertionError('Pinned exact-build schema is unavailable')

    def decoder_schema(self):
        return self.reference_schema


if __name__ == '__main__':
    unittest.main()
