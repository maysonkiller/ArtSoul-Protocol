BEGIN;

-- Non-empty intervals still require bounded receipt enumeration. The pinned
-- immutable Core can prove a longer empty interval by its monotonic workCount.
ALTER TABLE artsoul_private.ordinary_registration_ranges
    ADD CONSTRAINT ordinary_registration_range_size CHECK (
        through_block >= from_block AND (
            through_block - from_block < 1000 OR (
                chain_id=84532 AND core_address='0xc4b756b6e3714e4bab6e7dd4965400f390403cd2'
                AND through_block - from_block < 1000000 AND work_count_before=work_count_after
            )
        )
    );
ALTER TABLE artsoul_private.ordinary_registration_ranges DROP CONSTRAINT ordinary_registration_ranges_check1;

COMMIT;
