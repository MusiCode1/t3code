package expo.modules.t3voiceoverlay;

/**
 * The micro_frontend of TensorFlow with the settings of microWakeWord: 40 loudness values for every 10 ms of 16 kHz
 * sound, with steady noise removed. The constants and the order of the steps are theirs, and so is the rounding where
 * it changes quiet sound.
 */
final class Features {
    static final int RATE = 16000, STEP = RATE / 100, WINDOW = 480, CHANNELS = 40;
    private static final int FFT = 512, BINS = FFT / 2 + 1;
    private static final double LOW = 125, HIGH = 7500, HZ = (double) RATE / FFT;

    private static final double[] SHAPE = new double[WINDOW];
    /** Every bin belongs to the channel that rises over it, and with the rest of its weight to the one before. */
    private static final int[] CHANNEL = new int[BINS];
    private static final double[] RISING = new double[BINS];

    static {
        for (int i = 0; i < WINDOW; i++) SHAPE[i] = Math.floor((0.5 - 0.5 * Math.cos(2 * Math.PI / WINDOW * (i + 0.5))) * 4096 + 0.5) / 4096;
        double from = mel(LOW), wide = (mel(HIGH) - from) / (CHANNELS + 1);
        for (int k = 0; k < BINS; k++) {
            double at = (mel(k * HZ) - from) / wide;
            CHANNEL[k] = k < (int) (1.5 + LOW / HZ) || at > CHANNELS + 1 ? -1 : (int) Math.max(0, Math.ceil(at) - 1);
            RISING[k] = CHANNEL[k] + 1 - at;
        }
    }

    private Features() { }

    private static double mel(double hz) { return 1127 * Math.log1p(hz / 700); }

    /** @return [step][channel], each between 0 and about 26 */
    static float[][] of(short[] pcm) {
        int steps = pcm.length < WINDOW ? 0 : (pcm.length - WINDOW) / STEP + 1;
        float[][] out = new float[steps][CHANNELS];
        double[] re = new double[FFT], im = new double[FFT], sums = new double[CHANNELS + 2];
        long[] noise = new long[CHANNELS];
        for (int s = 0; s < steps; s++) {
            int top = 0;
            java.util.Arrays.fill(re, 0);
            java.util.Arrays.fill(im, 0);
            java.util.Arrays.fill(sums, 0);
            for (int i = 0; i < WINDOW; i++) {
                int v = (int) Math.floor(pcm[s * STEP + i] * SHAPE[i]);
                re[i] = v;
                top = Math.max(top, Math.abs(v));
            }
            int shift = Math.max(0, 15 - (32 - Integer.numberOfLeadingZeros(top)));
            fft(re, im);
            for (int k = 0; k < BINS; k++) {
                if (CHANNEL[k] < 0) continue;
                double a = Math.rint(re[k] * (1 << shift) / FFT), b = Math.rint(im[k] * (1 << shift) / FFT), e = a * a + b * b;
                // Channel n of the sums rises up to center n and falls after it. The first one is not used.
                sums[CHANNEL[k]] += e * RISING[k];
                sums[CHANNEL[k] + 1] += e * (1 - RISING[k]);
            }
            for (int c = 0; c < CHANNELS; c++) out[s][c] = loudness((long) Math.sqrt(sums[c + 1] * 4096) >> shift, noise, c);
        }
        return out;
    }

    /** Takes the slowly changing part away, evens out the volume, and turns it into a logarithm. */
    private static float loudness(long v, long[] noise, int c) {
        long up = v << 10, rate = (c & 1) == 0 ? 409 : 983;
        noise[c] = (up * rate + noise[c] * (16384 - rate)) >> 14;
        long left = Math.max((up - Math.min(noise[c], up)) >> 10, (v * 819) >> 14);
        double gain = Math.min(0x7fff, (1 << 21) * Math.pow(noise[c] / 128.0 + 80, -0.95));
        long snr = (long) (left * gain) >> 6;
        long even = (snr < 8192 ? (snr * snr) >> 20 : (snr >> 6) - 64) << 3;
        return even <= 1 ? 0 : Math.round(Math.log(even) * 64) * 0.0390625f;
    }

    private static void fft(double[] re, double[] im) {
        for (int i = 1, j = 0; i < FFT; i++) {
            int bit = FFT >> 1;
            for (; (j & bit) != 0; bit >>= 1) j ^= bit;
            j ^= bit;
            if (i < j) { double t = re[i]; re[i] = re[j]; re[j] = t; }
        }
        for (int n = 2; n <= FFT; n <<= 1) {
            for (int k = 0; k < n / 2; k++) {
                double c = Math.cos(2 * Math.PI * k / n), s = -Math.sin(2 * Math.PI * k / n);
                for (int i = k; i < FFT; i += n) {
                    int o = i + n / 2;
                    double x = re[o] * c - im[o] * s, y = re[o] * s + im[o] * c;
                    re[o] = re[i] - x; im[o] = im[i] - y;
                    re[i] += x; im[i] += y;
                }
            }
        }
    }
}
