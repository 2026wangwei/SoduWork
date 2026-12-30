"""Publish localized prose without changing signed installer records."""
from __future__ import annotations

import copy
import hashlib
import json
import sys
import urllib.error
import unittest
from unittest.mock import Mock, patch

import publish_release_notes as publisher
from test_release_notes import example_record


CATALOG_ROUTE = '/api/v1/admin/client-releases'
NOTES_ROUTE = '/api/v1/admin/client-release-notes/1.2.3?channel=stable'


class PublisherTests(unittest.TestCase):
    def setUp(self):
        self.record = example_record()
        self.catalog = {'releases': [
            {'id': 'current', 'version': '1.2.3', 'channel': 'stable', 'enabled': True,
             'notes': 'Immutable signed prose', 'signature': 'original-signature', 'sha256': 'a' * 64},
            {'id': 'previous', 'version': '1.2.2', 'channel': 'stable', 'enabled': True,
             'notes': 'Older immutable prose', 'signature': 'older-signature', 'sha256': 'b' * 64}]}
        self.current = {'version': '1.2.3', 'channel': 'stable', 'revision': 3,
                        'status': 'draft', 'locales': copy.deepcopy(self.record['locales'])}
        self.requests = []

    def request(self, route, body=None):
        self.requests.append((route, copy.deepcopy(body)))
        if route == CATALOG_ROUTE:
            self.assertIsNone(body, 'Installer catalog must never be written')
            return copy.deepcopy(self.catalog)
        self.assertEqual(route, NOTES_ROUTE)
        if body is None:
            if self.current is None:
                error = urllib.error.HTTPError('https://example.test' + route, 404, 'Not Found', {}, None)
                self.addCleanup(error.close)
                raise error
            return copy.deepcopy(self.current)
        self.assertEqual(set(body), {'locales', 'status', 'expectedRevision'})
        self.assertEqual(body['expectedRevision'], self.current['revision'] if self.current else 0)
        self.current = {'version': '1.2.3', 'channel': 'stable', 'revision': body['expectedRevision'] + 1,
                        'status': body['status'], 'locales': copy.deepcopy(body['locales'])}
        return {'ok': True, 'revision': self.current['revision']}

    def test_unavailable_or_empty_notes_block_deployment_without_any_http_request(self):
        request = Mock(side_effect=AssertionError('No network request is permitted'))
        self.record['locales'] = {}
        with self.assertRaisesRegex(ValueError, 'four release-note languages'):
            publisher.publish(self.record, request)
        self.record.update(status='unavailable', locales={}, sources=[], omitted=[])
        with self.assertRaisesRegex(ValueError, 'Release notes unavailable'):
            publisher.publish(self.record, request)
        request.assert_not_called()

    def test_preflight_rejects_outsize_section_titles_before_hub_access(self):
        self.record['locales']['en-US']['sections'][0]['title'] = 'x' * 201
        with self.assertRaisesRegex(ValueError, 'title exceeds'):
            publisher.publish(self.record, self.request, check_only=True)
        self.assertFalse(self.requests)

    def test_hub_preflight_detects_conflicts_before_installers_are_enabled(self):
        self.catalog['releases'].clear()
        result = publisher.publish(self.record, self.request, check_only=True)
        self.assertTrue(result['validated'])
        self.current['locales']['en-US']['summary'] = 'Manual release notes'
        with self.assertRaisesRegex(ValueError, 'Hub release notes differ'):
            publisher.publish(self.record, self.request, check_only=True)
        self.current = None
        self.assertEqual(publisher.publish(self.record, self.request, check_only=True)['revision'], 0)
        self.assertEqual(self.requests, [(NOTES_ROUTE, None)] * 3)

    def test_preflight_checks_the_artifact_without_hub_credentials(self):
        argv = ['publish_release_notes.py', '--check-only', '--file', 'notes.json']
        with patch.object(sys, 'argv', argv), \
                patch.object(publisher.Path, 'read_bytes', side_effect=lambda: json.dumps(self.record).encode()), \
                patch.object(publisher, 'publish', side_effect=AssertionError("No publishing during validation")):
            publisher.main()
            self.record.update(status='unavailable', locales={}, sources=[], omitted=[])
            with self.assertRaisesRegex(ValueError, 'Release notes unavailable'):
                publisher.main()

    def test_promotion_checks_the_same_bytes_before_and_after_activation(self):
        data = json.dumps(self.record).encode()
        argv = ['publish_release_notes.py', '--file', 'notes.json', '--hub', 'https://example.test',
                '--sha256', hashlib.sha256(data).hexdigest()]
        with patch.object(sys, 'argv', argv), \
                patch.object(publisher.Path, 'read_bytes', side_effect=[data, data + b' ']), \
                patch.object(publisher, 'publish', return_value={}) as publish:
            argv.append('--check-only')
            publisher.main()
            self.assertTrue(publish.call_args.kwargs['check_only'])
            argv.pop()
            with self.assertRaisesRegex(ValueError, 'accepted artifact'):
                publisher.main()
            publish.assert_called_once()

    def test_cli_rejects_unavailable_artifact_even_without_a_token(self):
        self.record.update(status='unavailable', locales={}, sources=[], omitted=[])
        argv = ['publish_release_notes.py', '--file', 'notes.json', '--hub', 'https://example.test']
        with patch.object(sys, 'argv', argv), \
             patch.object(publisher.Path, 'read_bytes', return_value=json.dumps(self.record).encode()), \
             patch.dict(publisher.os.environ, {'RELEASE_NOTES_HUB_TOKEN': ''}), \
             patch.object(urllib.request, 'build_opener') as network:
            with self.assertRaisesRegex(ValueError, 'Release notes unavailable'):
                publisher.main()
            network.return_value.open.assert_not_called()

    def test_matching_published_notes_are_verified_without_writing(self):
        self.current['status'] = 'published'
        result = publisher.publish(self.record, self.request)
        self.assertEqual(result['revision'], 3)
        self.assertTrue(all(body is None for _, body in self.requests))
        self.assertEqual(self.requests[-1][0], CATALOG_ROUTE)

    def test_existing_edits_require_the_reviewed_revision(self):
        self.current['locales']['en-US']['summary'] = 'Edited by another publisher.'
        for status in ['draft', 'published']:
            self.current['status'] = status
            with self.subTest(status=status):
                with self.assertRaisesRegex(ValueError, '--expected-revision'):
                    publisher.publish(self.record, self.request)
                with self.assertRaisesRegex(ValueError, 'revision changed'):
                    publisher.publish(self.record, self.request, expected_revision=2)
        self.assertTrue(all(body is None for _, body in self.requests))
        result = publisher.publish(self.record, self.request, expected_revision=3)
        self.assertEqual(result['revision'], 4)
        self.assertEqual(self.current['locales'], self.record['locales'])

    def test_expected_revision_requires_an_existing_record_unless_zero(self):
        self.current = None
        with self.assertRaisesRegex(ValueError, 'revision changed'):
            publisher.publish(self.record, self.request, expected_revision=3)
        self.assertIsNone(self.current)
        result = publisher.publish(self.record, self.request, expected_revision=0)
        self.assertEqual(result['revision'], 1)

    def test_publishes_with_current_revision_and_preserves_signed_catalog(self):
        before = copy.deepcopy(self.catalog)
        result = publisher.publish(self.record, self.request)
        self.assertEqual(result['revision'], 4)
        self.assertTrue(result['installerCatalogUnchanged'])
        self.assertEqual(self.catalog, before)
        writes = [(route, body) for route, body in self.requests if body is not None]
        self.assertEqual(len(writes), 1)
        self.assertEqual(writes[0][0], NOTES_ROUTE)
        self.assertEqual(writes[0][1], {'expectedRevision': 3, 'status': 'published',
                                      'locales': self.record['locales']})
        self.assertEqual(self.requests[0][0], CATALOG_ROUTE)
        self.assertEqual(self.requests[-1][0], CATALOG_ROUTE)

    def test_missing_metadata_is_created_with_revision_zero(self):
        self.current = None
        result = publisher.publish(self.record, self.request)
        self.assertEqual(result['revision'], 1)
        write = next(body for route, body in self.requests if body is not None)
        self.assertEqual(write['expectedRevision'], 0)

    def test_conflicting_revision_does_not_retry_or_write_installers(self):
        conflict = urllib.error.HTTPError('https://example.test', 409, 'Conflict', {}, None)
        self.addCleanup(conflict.close)
        def request(route, body=None):
            if body is not None:
                self.requests.append((route, copy.deepcopy(body)))
                raise conflict
            return self.request(route)
        with self.assertRaises(urllib.error.HTTPError) as raised:
            publisher.publish(self.record, request)
        self.assertIs(raised.exception, conflict)
        writes = [(route, body) for route, body in self.requests if body is not None]
        self.assertEqual(len(writes), 1)
        self.assertEqual(writes[0][0], NOTES_ROUTE)
        self.assertEqual(self.current['revision'], 3)

    def test_no_matching_enabled_stable_installer_prevents_notes_write(self):
        for change in [{'enabled': False}, {'channel': 'beta'}, {'version': '1.2.4'}]:
            with self.subTest(change=change):
                self.catalog['releases'][0] = {**self.catalog['releases'][0],
                    'enabled': True, 'channel': 'stable', 'version': '1.2.3', **change}
                self.requests = []
                with self.assertRaisesRegex(ValueError, 'matching installer'):
                    publisher.publish(self.record, self.request)
                self.assertEqual(self.requests, [(CATALOG_ROUTE, None)])

    def test_readback_prose_mismatch_is_detected(self):
        def request(route, body=None):
            response = self.request(route, body)
            if route == NOTES_ROUTE and body is None and self.current['revision'] == 4:
                response['locales']['en-US']['summary'] = 'Unexpected content'
            return response
        with self.assertRaisesRegex(ValueError, 'Published notes differ'):
            publisher.publish(self.record, request)

    def test_readback_must_match_status_version_channel_and_revision(self):
        for changes in [{'status': 'draft'}, {'version': '1.2.2'}, {'channel': 'beta'}, {'revision': 5}]:
            with self.subTest(changes=changes):
                self.current = None
                def request(route, body=None):
                    response = self.request(route, body)
                    if route == NOTES_ROUTE and body is None:
                        response.update(changes)
                    return response
                with self.assertRaisesRegex(ValueError, 'Published notes differ'):
                    publisher.publish(self.record, request)

    def test_duplicate_installer_ids_do_not_hide_catalog_changes(self):
        self.catalog['releases'].append(copy.deepcopy(self.catalog['releases'][0]))
        with self.assertRaisesRegex(ValueError, 'Duplicate installer IDs'):
            publisher.publish(self.record, self.request)
        self.assertEqual(self.requests, [(CATALOG_ROUTE, None)])

    def test_concurrent_signed_catalog_change_is_detected(self):
        reads = 0
        def request(route, body=None):
            nonlocal reads
            response = self.request(route, body)
            if route == CATALOG_ROUTE:
                reads += 1
                if reads == 2:
                    response['releases'][0]['signature'] = 'unexpected-change'
            return response
        with self.assertRaisesRegex(ValueError, 'Installer catalog changed'):
            publisher.publish(self.record, request)
        self.assertEqual(self.catalog['releases'][0]['signature'], 'original-signature')

    def test_notes_read_permission_errors_are_not_treated_as_missing_metadata(self):
        denied = urllib.error.HTTPError('https://example.test', 403, 'Forbidden', {}, None)
        self.addCleanup(denied.close)
        def request(route, body=None):
            if route == NOTES_ROUTE:
                raise denied
            return self.request(route, body)
        with self.assertRaises(urllib.error.HTTPError) as raised:
            publisher.publish(self.record, request)
        self.assertIs(raised.exception, denied)
        self.assertEqual(self.requests, [(CATALOG_ROUTE, None)])


if __name__ == '__main__':
    unittest.main()
