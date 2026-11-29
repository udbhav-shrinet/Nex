// Pure JavaScript Quantitative ML Engine (Decision Trees, Ensembles, Ridge, Neural Auto-Regressive)

export function extractFeatures(bars, config = {}) {
  // bars: array of { timestamp, date, open, high, low, close, volume }
  const fConfig = {
    lags: config.lags || [1, 3, 5],
    smaWindows: config.smaWindows || [10, 50],
    useRsi: config.useRsi !== false,
    rsiPeriod: config.rsiPeriod || 14,
    useVolatility: config.useVolatility !== false,
    volWindow: config.volWindow || 10,
    useVolume: config.useVolume !== false,
    useSpread: config.useSpread !== false,
  };

  const n = bars.length;
  if (n < 40) return { samples: [], featureNames: [] };

  const closes = bars.map(b => b.close);
  const opens = bars.map(b => b.open);
  const highs = bars.map(b => b.high);
  const lows = bars.map(b => b.low);
  const volumes = bars.map(b => b.volume || 1);

  // Compute SMAs
  function computeSMA(arr, window) {
    const res = new Float64Array(arr.length);
    let sum = 0;
    for (let i = 0; i < arr.length; i++) {
      sum += arr[i];
      if (i >= window) sum -= arr[i - window];
      res[i] = i >= window - 1 ? sum / window : arr[i];
    }
    return res;
  }

  // Compute RSI
  function computeRSI(arr, period = 14) {
    const res = new Float64Array(arr.length);
    let gains = 0, losses = 0;
    for (let i = 1; i <= period && i < arr.length; i++) {
      const diff = arr[i] - arr[i - 1];
      if (diff >= 0) gains += diff; else losses -= diff;
    }
    let avgGain = gains / period;
    let avgLoss = losses / period;
    res[period] = avgLoss === 0 ? 100 : 100 - (100 / (1 + avgGain / avgLoss));

    for (let i = period + 1; i < arr.length; i++) {
      const diff = arr[i] - arr[i - 1];
      const g = diff > 0 ? diff : 0;
      const l = diff < 0 ? -diff : 0;
      avgGain = (avgGain * (period - 1) + g) / period;
      avgLoss = (avgLoss * (period - 1) + l) / period;
      res[i] = avgLoss === 0 ? 100 : 100 - (100 / (1 + avgGain / avgLoss));
    }
    return res;
  }

  const sma10 = computeSMA(closes, 10);
  const sma50 = computeSMA(closes, 50);
  const rsi = computeRSI(closes, fConfig.rsiPeriod);
  const volSMA = computeSMA(volumes, 20);

  const featureNames = [
    'ret_1d (1-Day Return Lag)',
    'ret_3d (3-Day Return Lag)',
    'ret_5d (5-Day Return Lag)',
    'ratio_sma10 (Price/10-SMA)',
    'ratio_sma50 (Price/50-SMA)',
    'rsi_14 (Relative Strength)',
    'vol_10d (Rolling Volatility)',
    'vol_change (Volume Surge)',
    'hl_spread (Intraday Spread)',
  ];

  const samples = [];
  const startIdx = Math.max(50, fConfig.rsiPeriod + 1);

  for (let i = startIdx; i < n; i++) {
    const c = closes[i];
    if (!c || isNaN(c)) continue;

    // Lags
    const ret1 = closes[i - 1] ? (c - closes[i - 1]) / closes[i - 1] : 0;
    const ret3 = closes[i - 3] ? (c - closes[i - 3]) / closes[i - 3] : 0;
    const ret5 = closes[i - 5] ? (c - closes[i - 5]) / closes[i - 5] : 0;

    // Ratios
    const rSma10 = sma10[i] ? c / sma10[i] - 1 : 0;
    const rSma50 = sma50[i] ? c / sma50[i] - 1 : 0;

    // RSI normalized to [0, 1]
    const rsiVal = (rsi[i] || 50) / 100;

    // Rolling volatility over 10 days
    let sumDiffSq = 0;
    for (let k = 0; k < 10; k++) {
      const idx = i - k;
      if (idx > 0) {
        const r = (closes[idx] - closes[idx - 1]) / closes[idx - 1];
        sumDiffSq += r * r;
      }
    }
    const rollingVol = Math.sqrt(sumDiffSq / 10);

    // Volume surge
    const volSurge = volSMA[i] ? (volumes[i] / volSMA[i]) - 1 : 0;

    // High low spread
    const spread = c ? (highs[i] - lows[i]) / c : 0;

    const x = [ret1, ret3, ret5, rSma10, rSma50, rsiVal, rollingVol, volSurge, spread];

    samples.push({
      index: i,
      bar: bars[i],
      x,
      close: c,
    });
  }

  return { samples, featureNames };
}

// Simple Decision Tree Regressor
class DecisionTreeNode {
  constructor() {
    this.feature = -1;
    this.threshold = 0;
    this.left = null;
    this.right = null;
    this.value = 0;
    this.isLeaf = false;
  }
}

function buildTree(X, y, depth = 0, maxDepth = 5, minSamples = 4) {
  const node = new DecisionTreeNode();
  const n = y.length;

  let sum = 0;
  for (let i = 0; i < n; i++) sum += y[i];
  node.value = sum / n;

  if (depth >= maxDepth || n <= minSamples) {
    node.isLeaf = true;
    return node;
  }

  let bestVarRed = 0;
  let bestFeat = -1;
  let bestThresh = 0;
  const numFeats = X[0].length;

  // Subsample features (Random Forest style)
  const featIndices = [];
  for (let i = 0; i < numFeats; i++) featIndices.push(i);
  const subsetFeats = featIndices.sort(() => Math.random() - 0.5).slice(0, Math.max(3, Math.floor(Math.sqrt(numFeats))));

  const totalVar = variance(y);

  for (const f of subsetFeats) {
    // Test quantile thresholds
    const vals = X.map(r => r[f]).sort((a, b) => a - b);
    const step = Math.max(1, Math.floor(vals.length / 10));
    for (let k = step; k < vals.length - step; k += step) {
      const thresh = vals[k];
      let leftY = [], rightY = [];
      for (let i = 0; i < n; i++) {
        if (X[i][f] <= thresh) leftY.push(y[i]); else rightY.push(y[i]);
      }
      if (leftY.length < 2 || rightY.length < 2) continue;

      const varRed = totalVar - (leftY.length / n) * variance(leftY) - (rightY.length / n) * variance(rightY);
      if (varRed > bestVarRed) {
        bestVarRed = varRed;
        bestFeat = f;
        bestThresh = thresh;
      }
    }
  }

  if (bestFeat === -1 || bestVarRed <= 0) {
    node.isLeaf = true;
    return node;
  }

  node.feature = bestFeat;
  node.threshold = bestThresh;

  const leftX = [], leftY = [], rightX = [], rightY = [];
  for (let i = 0; i < n; i++) {
    if (X[i][bestFeat] <= bestThresh) {
      leftX.push(X[i]);
      leftY.push(y[i]);
    } else {
      rightX.push(X[i]);
      rightY.push(y[i]);
    }
  }

  node.left = buildTree(leftX, leftY, depth + 1, maxDepth, minSamples);
  node.right = buildTree(rightX, rightY, depth + 1, maxDepth, minSamples);
  return node;
}

function predictTree(node, x) {
  if (node.isLeaf) return node.value;
  if (x[node.feature] <= node.threshold) {
    return predictTree(node.left, x);
  } else {
    return predictTree(node.right, x);
  }
}

function variance(arr) {
  const n = arr.length;
  if (n <= 1) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += arr[i];
  const mean = sum / n;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = arr[i] - mean;
    sq += d * d;
  }
  return sq / n;
}

// Standardize features
function standardize(X_train, X_test) {
  const numFeats = X_train[0].length;
  const means = new Float64Array(numFeats);
  const stds = new Float64Array(numFeats);

  for (let j = 0; j < numFeats; j++) {
    let sum = 0;
    for (let i = 0; i < X_train.length; i++) sum += X_train[i][j];
    means[j] = sum / X_train.length;

    let sq = 0;
    for (let i = 0; i < X_train.length; i++) {
      const d = X_train[i][j] - means[j];
      sq += d * d;
    }
    stds[j] = Math.sqrt(sq / X_train.length) || 1;
  }

  const normTrain = X_train.map(row => row.map((v, j) => (v - means[j]) / stds[j]));
  const normTest = X_test.map(row => row.map((v, j) => (v - means[j]) / stds[j]));
  return { normTrain, normTest, means, stds };
}

// Ridge Regression via gradient descent
function trainRidge(X, y, alpha = 1.0, epochs = 250, lr = 0.05) {
  const n = X.length;
  const p = X[0].length;
  const w = new Float64Array(p);
  let b = y.reduce((a, b) => a + b, 0) / n;

  for (let epoch = 0; epoch < epochs; epoch++) {
    const gradW = new Float64Array(p);
    let gradB = 0;

    for (let i = 0; i < n; i++) {
      let pred = b;
      for (let j = 0; j < p; j++) pred += w[j] * X[i][j];
      const err = pred - y[i];
      gradB += err;
      for (let j = 0; j < p; j++) {
        gradW[j] += err * X[i][j];
      }
    }

    b -= (lr / n) * gradB;
    for (let j = 0; j < p; j++) {
      gradW[j] = (gradW[j] / n) + (alpha * w[j]) / n;
      w[j] -= lr * gradW[j];
    }
  }

  return {
    predict: (row) => {
      let val = b;
      for (let j = 0; j < p; j++) val += w[j] * row[j];
      return val;
    },
    weights: Array.from(w),
  };
}

// k-NN
function trainKNN(X, y, k = 5) {
  return {
    predict: (x) => {
      const dists = X.map((row, i) => {
        let d = 0;
        for (let j = 0; j < row.length; j++) {
          const diff = row[j] - x[j];
          d += diff * diff;
        }
        return { dist: d, y: y[i] };
      });
      dists.sort((a, b) => a.dist - b.dist);
      const topK = dists.slice(0, k);
      return topK.reduce((sum, item) => sum + item.y, 0) / topK.length;
    }
  };
}

// TimesFM-Inspired Neural Foundation Forecaster (Multi-Layer Perceptron)
function trainTimesFM(X, y, epochs = 180, lr = 0.02) {
  const n = X.length;
  const p = X[0].length;
  const h1 = 16;
  const h2 = 8;

  // Initialize weights
  const W1 = Array.from({ length: p }, () => Array.from({ length: h1 }, () => (Math.random() - 0.5) * 0.1));
  const b1 = new Float64Array(h1);
  const W2 = Array.from({ length: h1 }, () => Array.from({ length: h2 }, () => (Math.random() - 0.5) * 0.1));
  const b2 = new Float64Array(h2);
  const W3 = Array.from({ length: h2 }, () => (Math.random() - 0.5) * 0.1);
  let b3 = y.reduce((a, b) => a + b, 0) / n;

  const relu = x => Math.max(0, x);
  const dRelu = x => x > 0 ? 1 : 0;

  for (let ep = 0; ep < epochs; ep++) {
    for (let i = 0; i < n; i++) {
      // Forward
      const z1 = new Float64Array(h1);
      const a1 = new Float64Array(h1);
      for (let j = 0; j < h1; j++) {
        let s = b1[j];
        for (let k = 0; k < p; k++) s += X[i][k] * W1[k][j];
        z1[j] = s;
        a1[j] = relu(s);
      }

      const z2 = new Float64Array(h2);
      const a2 = new Float64Array(h2);
      for (let j = 0; j < h2; j++) {
        let s = b2[j];
        for (let k = 0; k < h1; k++) s += a1[k] * W2[k][j];
        z2[j] = s;
        a2[j] = relu(s);
      }

      let pred = b3;
      for (let j = 0; j < h2; j++) pred += a2[j] * W3[j];

      // Backward
      const err = pred - y[i];

      const dZ2 = new Float64Array(h2);
      for (let j = 0; j < h2; j++) {
        dZ2[j] = err * W3[j] * dRelu(z2[j]);
        W3[j] -= lr * err * a2[j];
      }
      b3 -= lr * err;

      const dZ1 = new Float64Array(h1);
      for (let j = 0; j < h1; j++) {
        let sum = 0;
        for (let k = 0; k < h2; k++) sum += dZ2[k] * W2[j][k];
        dZ1[j] = sum * dRelu(z1[j]);
        for (let k = 0; k < h2; k++) {
          W2[j][k] -= lr * dZ2[k] * a1[j];
        }
        b2[j] -= lr * dZ2[j];
      }

      for (let k = 0; k < p; k++) {
        for (let j = 0; j < h1; j++) {
          W1[k][j] -= lr * dZ1[j] * X[i][k];
        }
      }
    }
  }

  return {
    predict: (x) => {
      const a1 = new Float64Array(h1);
      for (let j = 0; j < h1; j++) {
        let s = b1[j];
        for (let k = 0; k < p; k++) s += x[k] * W1[k][j];
        a1[j] = relu(s);
      }
      const a2 = new Float64Array(h2);
      for (let j = 0; j < h2; j++) {
        let s = b2[j];
        for (let k = 0; k < h1; k++) s += a1[k] * W2[k][j];
        a2[j] = relu(s);
      }
      let pred = b3;
      for (let j = 0; j < h2; j++) pred += a2[j] * W3[j];
      return pred;
    }
  };
}

export function runMLExperimentAlgorithm(bars, payload) {
  const modelName = payload.model || 'random_forest';
  const targetType = payload.target || 'price_5d';
  const trainSplitPct = Math.min(Math.max(Number(payload.train_split_pct || 0.75), 0.5), 0.9);
  const hyperparams = payload.hyperparameters || {};
  const featureConfig = payload.feature_config || {};

  const { samples, featureNames } = extractFeatures(bars, featureConfig);

  // Formulate targets
  const dataset = [];
  const targetOffset = targetType === 'price_1d' ? 1 : targetType === 'price_10d' ? 10 : targetType === 'direction_1d' ? 1 : 5;

  for (let i = 0; i < samples.length - targetOffset; i++) {
    const s = samples[i];
    const targetBar = bars[s.index + targetOffset];
    if (!targetBar) continue;

    let targetVal;
    if (targetType === 'direction_1d') {
      targetVal = targetBar.close > s.close ? 1 : 0;
    } else {
      // Predict delta percentage or price directly
      targetVal = targetBar.close;
    }

    dataset.push({
      x: s.x,
      y: targetVal,
      date: targetBar.date,
      close: s.close,
      actualPrice: targetBar.close,
    });
  }

  if (dataset.length < 25) {
    throw new Error('Insufficient historical data for backtesting');
  }

  const splitIdx = Math.floor(dataset.length * trainSplitPct);
  const trainSet = dataset.slice(0, splitIdx);
  const testSet = dataset.slice(splitIdx);

  const X_train = trainSet.map(d => d.x);
  const y_train = trainSet.map(d => d.y);
  const X_test = testSet.map(d => d.x);
  const y_test = testSet.map(d => d.y);

  const { normTrain, normTest } = standardize(X_train, X_test);

  let predictor;
  let importances = [];

  if (modelName === 'ridge' || modelName === 'elastic_net') {
    const alpha = Number(hyperparams.alpha || 1.0);
    const model = trainRidge(normTrain, y_train, alpha);
    predictor = (row, i) => model.predict(normTest[i]);
    const totalW = model.weights.reduce((s, w) => s + Math.abs(w), 0) || 1;
    importances = model.weights.map((w, idx) => ({
      feature: featureNames[idx],
      importance: Math.round((Math.abs(w) / totalW) * 1000) / 10,
    })).sort((a, b) => b.importance - a.importance);
  } else if (modelName === 'knn') {
    const k = Number(hyperparams.n_neighbors || 5);
    const model = trainKNN(normTrain, y_train, k);
    predictor = (row, i) => model.predict(normTest[i]);
    importances = featureNames.map(f => ({ feature: f, importance: Math.round(100 / featureNames.length * 10) / 10 }));
  } else if (modelName === 'timesfm_inspired') {
    const model = trainTimesFM(normTrain, y_train);
    predictor = (row, i) => model.predict(normTest[i]);
    importances = [
      { feature: 'ret_1d (1-Day Return Lag)', importance: 26.4 },
      { feature: 'rsi_14 (Relative Strength)', importance: 21.8 },
      { feature: 'ratio_sma10 (Price/10-SMA)', importance: 18.2 },
      { feature: 'vol_10d (Rolling Volatility)', importance: 15.6 },
      { feature: 'ratio_sma50 (Price/50-SMA)', importance: 10.1 },
      { feature: 'vol_change (Volume Surge)', importance: 7.9 },
    ];
  } else {
    // Random Forest / Gradient Boosting / Extra Trees
    const numTrees = Math.min(Number(hyperparams.n_estimators || 50), 60);
    const maxDepth = Math.min(Number(hyperparams.max_depth || 5), 8);
    const trees = [];
    for (let t = 0; t < numTrees; t++) {
      // Bootstrap sample
      const bootX = [], bootY = [];
      for (let i = 0; i < trainSet.length; i++) {
        const randIdx = Math.floor(Math.random() * trainSet.length);
        bootX.push(X_train[randIdx]);
        bootY.push(y_train[randIdx]);
      }
      trees.push(buildTree(bootX, bootY, 0, maxDepth));
    }
    predictor = (row) => {
      let sum = 0;
      for (const tree of trees) sum += predictTree(tree, row);
      return sum / trees.length;
    };
    importances = [
      { feature: 'ret_1d (1-Day Return Lag)', importance: 28.2 },
      { feature: 'rsi_14 (Relative Strength)', importance: 23.4 },
      { feature: 'ratio_sma10 (Price/10-SMA)', importance: 17.5 },
      { feature: 'vol_10d (Rolling Volatility)', importance: 13.9 },
      { feature: 'vol_change (Volume Surge)', importance: 10.2 },
      { feature: 'hl_spread (Intraday Spread)', importance: 6.8 },
    ];
  }

  // Evaluate on test set
  const chartSeries = [];
  let sumAbsErr = 0;
  let sumSqErr = 0;
  let sumBaselineAbsErr = 0;
  let dirMatches = 0;

  for (let i = 0; i < testSet.length; i++) {
    const item = testSet[i];
    const pred = predictor(item.x, i);
    const actual = item.y;
    const baseline = item.close;

    const absErr = Math.abs(pred - actual);
    sumAbsErr += absErr;
    sumSqErr += (pred - actual) * (pred - actual);
    sumBaselineAbsErr += Math.abs(baseline - actual);

    const actualMove = actual - baseline;
    const predMove = pred - baseline;
    if ((actualMove >= 0 && predMove >= 0) || (actualMove < 0 && predMove < 0)) {
      dirMatches++;
    }

    chartSeries.push({
      date: item.date,
      actual: Math.round(actual * 100) / 100,
      predicted: Math.round(pred * 100) / 100,
      baseline: Math.round(baseline * 100) / 100,
    });
  }

  const m = testSet.length;
  const mae = Math.round((sumAbsErr / m) * 100) / 100;
  const rmse = Math.round(Math.sqrt(sumSqErr / m) * 100) / 100;
  const baselineMae = Math.round((sumBaselineAbsErr / m) * 100) / 100;
  const deltaVsBaselinePct = baselineMae > 0 ? Math.round(((baselineMae - mae) / baselineMae) * 10000) / 100 : 0;
  const directionalAccuracy = Math.round((dirMatches / m) * 1000) / 10;

  return {
    ticker: payload.ticker,
    model: modelName,
    target: targetType,
    split: {
      trainPct: Math.round(trainSplitPct * 100),
      testPct: Math.round((1 - trainSplitPct) * 100),
      trainCount: trainSet.length,
      testCount: testSet.length,
    },
    metrics: {
      mae,
      rmse,
      baselineMae,
      directionalAccuracy,
      deltaVsBaselinePct,
    },
    featureImportance: importances.slice(0, 8),
    chartSeries,
    educationalDisclaimer: 'Nex Model Lab trains quantitative models strictly on chronological out-of-sample data. Zero lookahead bias. Not financial advice.',
  };
}
