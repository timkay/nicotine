"""Resolve app-owned native package identities without changing catalog identity.

Desktop and source bundles use resource.json's identifier. Android may declare
android.package, and iOS may declare ios.identifier, for their store identities.
"""


def platform_identifier(metadata, platform):
    field = 'package' if platform == 'android' else 'identifier'
    return metadata.get(platform, {}).get(field, metadata['identifier'])


def apple_listing_name(display_name):
    """Apple store titles carry our publisher prefix; Home Screen labels stay short."""
    return 'TC ' + display_name


def android_version_code(metadata):
    """App-owned Android deployment counter, independent of other OS versions."""
    override = metadata.get('android', {}).get('version_code')
    if override is None:
        parts = list(map(int, metadata['version'].split('.')))
        if len(parts) not in (3, 4):
            raise ValueError('Android versions require three or four components')
        override = parts[0] * 1000000 + parts[1] * 10000 + parts[2]
        if len(parts) == 4:
            override += parts[3]
    if type(override) is not int or not 0 < override <= 2100000000:
        raise ValueError('Android versionCode is outside its supported range')
    return override
