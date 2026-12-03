import { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { PageHeader } from '../../components/layout/PageHeader';
import { AnimatedLoader } from '../../components/ui/AnimatedLoader';
import { IconGlyph } from '../../components/ui/IconGlyph';
import { ActionTiles, KpiGrid } from '../shared/FeatureCards';
import { AgentCard } from '../../components/buyer/AgentCard';
import { LoanOfficerCard } from '../../components/buyer/LoanOfficerCard';
import { ListingCard } from '../../components/buyer/ListingCard';
import { OpenHouseCard } from '../../components/buyer/OpenHouseCard';
import { ZipInputWithLocation } from '../../components/ui/ZipInputWithLocation';
import { useToast } from '../../components/ui/ToastProvider';
import { resolveUserId, unwrapList } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import * as marketplaceApi from '../../api/marketplace';
import * as zipApi from '../../api/zipcodes';
import {
  CLOSEST_FALLBACK_RADIUS_MILES,
  CONSUMER_SEARCH_RADIUS_MILES,
  getClaimedZipsFromEntity,
  selectByZipProximity,
} from '../../lib/consumerZipProximity';

function toPrice(value, cents) {
  if (typeof value === 'number' && value > 0) return value;
  if (typeof cents === 'number' && cents > 0) return cents / 100;
  const asNum = Number(value);
  return Number.isFinite(asNum) && asNum > 0 ? asNum : 0;
}

function normalizeAgent(item) {
  return {
    id: item?._id || item?.id,
    raw: item,
  };
}

function normalizeListing(item) {
  return {
    id: item?._id || item?.id,
    raw: item,
  };
}

function normalizeOpenHouse(listing, openHouse, index) {
  return {
    id: openHouse?._id || openHouse?.id || `${listing?._id || listing?.id || 'listing'}-${index}`,
    raw: { listing, openHouse },
  };
}

function normalizeLoanOfficer(item) {
  return {
    id: item?._id || item?.id,
    raw: item,
  };
}

function getClaimedZips(entity) {
  return getClaimedZipsFromEntity(entity);
}

function filterListingsByZipMap(rows, zipMap) {
  if (!zipMap || Object.keys(zipMap).length === 0) return rows;
  return rows.filter((row) => {
    const source = row?.raw?.listing || row?.raw;
    const val = source?.zipCode || source?.zipcode || source?.postalCode || source?.address?.zip;
    return val && zipMap[String(val).trim()] != null;
  });
}

function normalizeZip(val) {
  return String(val ?? '').trim();
}

function getListingZip(row) {
  const source = row?.raw?.listing || row?.raw;
  return normalizeZip(source?.zipCode || source?.zipcode || source?.postalCode || source?.address?.zip);
}

function sortRowsByZipProximity(rows, zipMap, exactZip, getCandidateZips) {
  if (!zipMap || Object.keys(zipMap).length === 0 || !exactZip) return rows;
  const exact = normalizeZip(exactZip);
  const enriched = rows.map((row, idx) => {
    const zips = (getCandidateZips(row) || []).map(normalizeZip).filter(Boolean);
    const distances = zips
      .map((z) => {
        const d = zipMap[z];
        return Number.isFinite(d) ? { zip: z, distance: d } : null;
      })
      .filter(Boolean);
    if (distances.length === 0) return { row, idx, matched: false, isExact: false, distance: Infinity };
    const best = distances.reduce((min, cur) => (cur.distance < min.distance ? cur : min), distances[0]);
    const isExact = distances.some((d) => d.zip === exact);
    return { row, idx, matched: true, isExact, distance: best.distance };
  });

  return enriched
    .filter((e) => e.matched)
    .sort((a, b) => {
      if (a.isExact !== b.isExact) return a.isExact ? -1 : 1;
      if (a.distance !== b.distance) return a.distance - b.distance;
      return a.idx - b.idx;
    })
    .map((e) => e.row);
}

const TAB_CONFIG = [
  { key: 'agents', label: 'Agents', icon: 'person', color: 'blue' },
  { key: 'homes', label: 'Homes for Sale', icon: 'home', color: 'purple' },
  { key: 'openHouses', label: 'Open Houses', icon: 'event', color: 'orange' },
  { key: 'loanOfficers', label: 'Loan Officers', icon: 'accountBalance', color: 'green' },
];

const EMPTY_STATE_CONFIG = {
  agents: {
    title: 'No agents found',
    subtitle: 'Try searching in a different ZIP code or expand your search area.',
    icon: 'person',
  },
  homes: {
    title: 'No listings found',
    subtitle: 'Try searching by ZIP code or city to discover listings.',
    icon: 'home',
  },
  openHouses: {
    title: 'No open houses found',
    subtitle: 'Try searching by ZIP code or city to discover upcoming open houses.',
    icon: 'event',
  },
  loanOfficers: {
    title: 'No loan officers found',
    subtitle: 'Try searching in a different ZIP code or expand your search area.',
    icon: 'accountBalance',
  },
};

export function BuyerHomePage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const { showToast } = useToast();
  const [zipCode, setZipCode] = useState('');
  const [activeTab, setActiveTab] = useState('agents');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [agents, setAgents] = useState([]);
  const [listings, setListings] = useState([]);
  const [openHouses, setOpenHouses] = useState([]);
  const [loanOfficers, setLoanOfficers] = useState([]);
  const [favoriteIds, setFavoriteIds] = useState(new Set());
  const [withinRadiusMap, setWithinRadiusMap] = useState({});
  const [fallbackRadiusMap, setFallbackRadiusMap] = useState({});
  const [searchedZip, setSearchedZip] = useState('');
  const [visibleAgentsCount, setVisibleAgentsCount] = useState(10);
  const resultsRef = useRef(null);

  const userId = resolveUserId(user);
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;

  const load = useCallback(async (zip = '', options = {}) => {
    const { scrollToResults = false } = options;
    setLoading(true);
    setError('');
    let zipMap = {};
    let wideZipMap = {};
    const normalizedZip = normalizeZip(zip);
    const hasValidZip = /^\d{5}$/.test(normalizedZip);
    setSearchedZip(hasValidZip ? normalizedZip : '');
    if (hasValidZip) {
      try {
        zipMap = await zipApi.getZipCodesWithinMiles(normalizedZip, CONSUMER_SEARCH_RADIUS_MILES);
        setWithinRadiusMap(zipMap);
      } catch (e) {
        zipMap = {};
        setWithinRadiusMap({});
      }
    } else {
      setWithinRadiusMap({});
      setFallbackRadiusMap({});
    }

    const results = await Promise.allSettled([
      marketplaceApi.getAllAgents(1),
      marketplaceApi.getListings(),
      marketplaceApi.getLoanOfficers(),
    ]);

    const [agentRes, listingRes, loanRes] = results.map((r) => (r.status === 'fulfilled' ? r.value : null));

    const rawAgents = agentRes ? unwrapList(agentRes, ['agents', 'data']) : [];
    const rawListings = listingRes ? unwrapList(listingRes, ['listings', 'data']) : [];
    const rawLoanOfficers = loanRes ? unwrapList(loanRes, ['loanOfficers', 'data']) : [];

    const normalizedAgents = rawAgents.map(normalizeAgent);
    const normalizedLoanOfficers = rawLoanOfficers.map(normalizeLoanOfficer);
    const normalizedOpenHouses = [];
    rawListings.forEach((listing) => {
      const ohs = Array.isArray(listing?.openHouses) ? listing.openHouses : [];
      ohs.forEach((oh, idx) => normalizedOpenHouses.push(normalizeOpenHouse(listing, oh, idx)));
    });

    // If nobody is within 25 miles, load a wider radius to pick the 3 closest (spec fallback)
    if (hasValidZip) {
      const agentsInRadius = selectByZipProximity(normalizedAgents, {
        radiusZipMap: zipMap,
        exactZip: normalizedZip,
        getZips: (row) => getClaimedZips(row?.raw),
        fallbackCount: 0,
      });
      const losInRadius = selectByZipProximity(normalizedLoanOfficers, {
        radiusZipMap: zipMap,
        exactZip: normalizedZip,
        getZips: (row) => getClaimedZips(row?.raw),
        fallbackCount: 0,
      });
      if (agentsInRadius.length === 0 || losInRadius.length === 0) {
        try {
          wideZipMap = await zipApi.getZipCodesWithinMiles(
            normalizedZip,
            CLOSEST_FALLBACK_RADIUS_MILES
          );
          setFallbackRadiusMap(wideZipMap);
        } catch (e) {
          wideZipMap = {};
          setFallbackRadiusMap({});
        }
      } else {
        setFallbackRadiusMap({});
      }
    }

    setAgents(normalizedAgents);
    setListings(rawListings.map(normalizeListing));
    setOpenHouses(normalizedOpenHouses);
    setLoanOfficers(normalizedLoanOfficers);

    if (userId) {
      const favs = new Set();
      rawAgents.forEach((a) => {
        const id = a?._id || a?.id;
        const likes = a?.likes;
        if (id && Array.isArray(likes) && likes.includes(userId)) favs.add(`agent-${id}`);
      });
      rawLoanOfficers.forEach((a) => {
        const id = a?._id || a?.id;
        const likes = a?.likes;
        if (id && Array.isArray(likes) && likes.includes(userId)) favs.add(`lo-${id}`);
      });
      rawListings.forEach((a) => {
        const id = a?._id || a?.id;
        const likes = a?.likes;
        if (id && Array.isArray(likes) && likes.includes(userId)) favs.add(`listing-${id}`);
      });
      setFavoriteIds(favs);
    }

    const failures = results.filter((r) => r.status === 'rejected');
    if (failures.length > 0) {
      const msg = failures.length === 3 ? 'Unable to load data. Please try again.' : 'Some data could not be loaded.';
      setError(msg);
      showToastRef.current({ type: 'error', message: msg });
    } else if (hasValidZip && Object.keys(zipMap).length > 0) {
      showToastRef.current({ type: 'success', message: `Found results for ZIP ${normalizedZip}` });
      marketplaceApi.addAgentSearch(normalizedZip).catch(() => {});
    }
    if (scrollToResults) {
      requestAnimationFrame(() => {
        resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
    setLoading(false);
  }, [userId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const tabFromState = location.state?.tab;
    if (tabFromState && TAB_CONFIG.some((t) => t.key === tabFromState)) {
      setActiveTab(tabFromState);
    }
  }, [location.state?.tab]);

  useEffect(() => {
    const prefillZip = location.state?.prefillZip || location.state?.zip;
    if (prefillZip && String(prefillZip).trim()) {
      setZipCode(String(prefillZip).trim());
      setActiveTab('agents');
      load(String(prefillZip).trim());
    }
  }, [location.state?.prefillZip, location.state?.zip]);

  useEffect(() => {
    setVisibleAgentsCount(10);
  }, [searchedZip]);

  const openRow = useCallback(async (row) => {
    if (!row?.id) return;

    if (activeTab === 'agents') {
      await marketplaceApi.addAgentProfileView(row.id).catch(() => {});
      navigate('/agent-detail', { state: { agent: row.raw } });
      return;
    }

    if (activeTab === 'homes') {
      await marketplaceApi.addListingView(row.id).catch(() => {});
      navigate('/listing-detail', { state: { listing: row.raw } });
      return;
    }

    if (activeTab === 'openHouses') {
      const listingId = row?.raw?.listing?._id || row?.raw?.listing?.id;
      if (listingId) {
        marketplaceApi.addListingView(listingId).catch(() => {});
        marketplaceApi.addListingSearch(listingId).catch(() => {});
      }
      navigate('/listing-detail', { state: { listing: row.raw.listing, openHouse: row.raw.openHouse } });
      return;
    }

    navigate('/loan-officer-detail', { state: { loanOfficer: row.raw } });
  }, [activeTab, navigate]);

  const favoriteRow = useCallback(async (row) => {
    if (!row?.id) return;
    if (!userId) {
      showToast({ type: 'error', message: 'Please sign in to save favorites' });
      return;
    }
    if (activeTab === 'agents') {
      const wasFav = favoriteIds.has(`agent-${row.id}`);
      setFavoriteIds((prev) => {
        const next = new Set(prev);
        if (next.has(`agent-${row.id}`)) next.delete(`agent-${row.id}`);
        else next.add(`agent-${row.id}`);
        return next;
      });
      try {
        await marketplaceApi.likeAgent(row.id, userId);
        showToast({ type: 'success', message: wasFav ? 'Removed from favorites' : 'Added to favorites' });
      } catch (e) {
        setFavoriteIds((prev) => {
          const next = new Set(prev);
          if (wasFav) next.add(`agent-${row.id}`);
          else next.delete(`agent-${row.id}`);
          return next;
        });
        showToast({ type: 'error', message: e?.message || 'Could not update favorite' });
      }
      return;
    }
    if (activeTab === 'homes' || activeTab === 'openHouses') {
      const listing = row?.raw?.listing || row?.raw;
      const listingId = listing?._id || listing?.id;
      if (!listingId) return;
      const wasFav = favoriteIds.has(`listing-${listingId}`);
      setFavoriteIds((prev) => {
        const next = new Set(prev);
        if (next.has(`listing-${listingId}`)) next.delete(`listing-${listingId}`);
        else next.add(`listing-${listingId}`);
        return next;
      });
      try {
        await marketplaceApi.likeListing({ userId, listingId, listing });
        showToast({ type: 'success', message: wasFav ? 'Removed from favorites' : 'Saved listing' });
      } catch (e) {
        setFavoriteIds((prev) => {
          const next = new Set(prev);
          if (wasFav) next.add(`listing-${listingId}`);
          else next.delete(`listing-${listingId}`);
          return next;
        });
        showToast({ type: 'error', message: e?.message || 'Could not save listing' });
      }
      return;
    }
    const wasFav = favoriteIds.has(`lo-${row.id}`);
    setFavoriteIds((prev) => {
      const next = new Set(prev);
      if (next.has(`lo-${row.id}`)) next.delete(`lo-${row.id}`);
      else next.add(`lo-${row.id}`);
      return next;
    });
    try {
      await marketplaceApi.likeLoanOfficer(row.id, userId);
      showToast({ type: 'success', message: wasFav ? 'Removed from favorites' : 'Added to favorites' });
    } catch (e) {
      setFavoriteIds((prev) => {
        const next = new Set(prev);
        if (wasFav) next.add(`lo-${row.id}`);
        else next.delete(`lo-${row.id}`);
        return next;
      });
      showToast({ type: 'error', message: e?.message || 'Could not update favorite' });
    }
  }, [activeTab, userId, favoriteIds, showToast]);

  const tabData = useMemo(() => {
    const zipMap = withinRadiusMap;
    const hasZipFilter = Boolean(searchedZip) && Object.keys(zipMap).length > 0;

    if (!searchedZip) {
      return {
        agents,
        homes: listings,
        openHouses,
        loanOfficers,
      };
    }

    const agentsNear = selectByZipProximity(agents, {
      radiusZipMap: zipMap,
      fallbackZipMap: fallbackRadiusMap,
      exactZip: searchedZip,
      getZips: (row) => getClaimedZips(row?.raw),
    });
    const loanOfficersNear = selectByZipProximity(loanOfficers, {
      radiusZipMap: zipMap,
      fallbackZipMap: fallbackRadiusMap,
      exactZip: searchedZip,
      getZips: (row) => getClaimedZips(row?.raw),
    });

    const filteredHomes = hasZipFilter ? filterListingsByZipMap(listings, zipMap) : listings;
    const filteredOpenHouses = hasZipFilter ? filterListingsByZipMap(openHouses, zipMap) : openHouses;

    return {
      agents: agentsNear,
      homes: sortRowsByZipProximity(filteredHomes, zipMap, searchedZip, (row) => [getListingZip(row)]),
      openHouses: sortRowsByZipProximity(filteredOpenHouses, zipMap, searchedZip, (row) => [getListingZip(row)]),
      loanOfficers: loanOfficersNear,
    };
  }, [agents, listings, openHouses, loanOfficers, withinRadiusMap, fallbackRadiusMap, searchedZip]);

  const kpis = useMemo(() => [
    { label: 'Agents Found', value: String(tabData.agents.length) },
    { label: 'Listings Found', value: String(tabData.homes.length) },
    { label: 'Open Houses', value: String(tabData.openHouses.length) },
    { label: 'Loan Officers', value: String(tabData.loanOfficers.length) },
  ], [tabData]);

  const currentTabConfig = TAB_CONFIG.find((t) => t.key === activeTab);
  const isEmpty = tabData[activeTab].length === 0;
  const visibleAgents = searchedZip ? tabData.agents.slice(0, visibleAgentsCount) : tabData.agents;
  const hasMoreAgents = searchedZip && tabData.agents.length > visibleAgents.length;

  return (
    <div className="page-body">
      <PageHeader title="Home" subtitle="Find agents, homes, open houses, and rebate-friendly lenders." icon="home" />

      <section className="glass-card buyer-search-panel">
        <div className="buyer-search-copy">
          <h3>Search by ZIP Code</h3>
          <p>Enter your location and discover local rebate-ready professionals and properties.</p>
        </div>
        <div className="buyer-search-controls">
          <ZipInputWithLocation
            value={zipCode}
            onChange={(e) => setZipCode(e.target.value)}
            placeholder="Enter ZIP code (e.g. 10001)"
            onLocationError={(msg) => showToast({ type: 'error', message: msg })}
            onLocationPicked={({ zip }) => {
              if (zip) load(zip, { scrollToResults: true });
            }}
          />
          <button
            className="btn primary"
            type="button"
            onClick={() => {
              const z = zipCode.trim();
              if (z && !/^\d{5}$/.test(z)) {
                showToast({ type: 'error', message: 'Please enter a valid 5-digit ZIP code' });
                return;
              }
              load(z || '', { scrollToResults: true });
            }}
          >
            Search
          </button>
          {zipCode.trim() && (
            <button
              className="btn ghost"
              type="button"
              onClick={() => {
                setZipCode('');
                load('', { scrollToResults: true });
                showToast({ type: 'info', message: 'Showing all results' });
              }}
            >
              Clear
            </button>
          )}
        </div>
      </section>

      <KpiGrid items={kpis} />

      <ActionTiles
        items={[
          { label: 'Rebate Calculator', caption: 'Estimate your closing credit', onClick: () => navigate('/rebate-calculator') },
          { label: 'Full Survey', caption: 'Leave reviews after closing', onClick: () => navigate('/post-closing-survey') },
          { label: 'Buying Checklist', caption: 'Stay compliant end-to-end', onClick: () => navigate('/checklist?type=buyer') },
          { label: 'Selling Checklist', caption: 'Track every milestone', onClick: () => navigate('/checklist?type=seller') },
        ]}
      />

      <section ref={resultsRef} className="glass-card buyer-market">
        <div className="buyer-home-tabs">
          {TAB_CONFIG.map((tab) => (
            <button
              key={tab.key}
              type="button"
              className={`buyer-home-tab buyer-home-tab--${tab.color} ${activeTab === tab.key ? 'active' : ''}`}
              onClick={() => setActiveTab(tab.key)}
            >
              <span className="buyer-home-tab-icon">
                <IconGlyph name={tab.icon} filled={activeTab === tab.key} />
              </span>
              <span className="buyer-home-tab-label">{tab.label}</span>
            </button>
          ))}
        </div>

        {loading ? <AnimatedLoader variant="card" label="Loading data..." /> : null}
        {error ? <p className="error-text">{error}</p> : null}

        {!loading && !error && isEmpty && (
          <div className={`buyer-empty-state buyer-empty-state--${currentTabConfig?.color || 'blue'}`}>
            <div className="buyer-empty-state-icon">
              <IconGlyph name={EMPTY_STATE_CONFIG[activeTab]?.icon || 'search'} filled />
            </div>
            <h3 className="buyer-empty-state-title">{EMPTY_STATE_CONFIG[activeTab]?.title || 'No results'}</h3>
            <p className="buyer-empty-state-subtitle">{EMPTY_STATE_CONFIG[activeTab]?.subtitle || 'Try adjusting your search.'}</p>
          </div>
        )}

        {!loading && !error && !isEmpty && activeTab === 'agents' && (
          <div className="buyer-cards-grid buyer-cards-grid--profile">
            {visibleAgents.map((item) => (
              <AgentCard
                key={item.id}
                agent={item.raw}
                isFavorite={favoriteIds.has(`agent-${item.id}`)}
                onTap={() => openRow(item)}
                onContact={() => { marketplaceApi.addAgentContact(item.id).catch(() => {}); navigate('/buyer-lead-form', { state: { agent: item.raw } }); }}
                onToggleFavorite={() => favoriteRow(item)}
              />
            ))}
            {hasMoreAgents ? (
              <button
                type="button"
                className="btn ghost"
                onClick={() => setVisibleAgentsCount((count) => count + 10)}
              >
                Load more
              </button>
            ) : null}
          </div>
        )}

        {!loading && !error && !isEmpty && activeTab === 'loanOfficers' && (
          <div className="buyer-cards-grid buyer-cards-grid--profile">
            {tabData.loanOfficers.map((item) => (
              <LoanOfficerCard
                key={item.id}
                loanOfficer={item.raw}
                isFavorite={favoriteIds.has(`lo-${item.id}`)}
                onTap={() => openRow(item)}
                onContact={() => { navigate('/buyer-lead-form', { state: { loanOfficer: item.raw } }); }}
                onToggleFavorite={() => favoriteRow(item)}
              />
            ))}
          </div>
        )}

        {!loading && !error && !isEmpty && activeTab === 'homes' && (
          <div className="buyer-cards-grid buyer-cards-grid--listing">
            {tabData.homes.map((item) => (
              <ListingCard
                key={item.id}
                listing={item.raw}
                isFavorite={favoriteIds.has(`listing-${item.id}`)}
                onTap={() => openRow(item)}
                onToggleFavorite={() => favoriteRow(item)}
              />
            ))}
          </div>
        )}

        {!loading && !error && !isEmpty && activeTab === 'openHouses' && (
          <div className="buyer-cards-grid buyer-cards-grid--listing">
            {tabData.openHouses.map((item) => (
              <OpenHouseCard
                key={item.id}
                listing={item.raw.listing}
                openHouse={item.raw.openHouse}
                isFavorite={favoriteIds.has(`listing-${item.raw.listing?._id || item.raw.listing?.id}`)}
                onTap={() => openRow(item)}
                onToggleFavorite={() => favoriteRow(item)}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
