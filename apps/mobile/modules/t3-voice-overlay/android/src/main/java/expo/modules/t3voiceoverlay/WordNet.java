package expo.modules.t3voiceoverlay;

import java.util.ArrayList;
import java.util.List;

/**
 * Runs a microWakeWord detection network on a whole piece of sound. The file is their tflite as published. It is a
 * plain chain: a convolution over 5 steps that moves 3 at a time, pairs of a filter per channel and a mix of the
 * channels, and one weighted sum over the last few results. The queues between them are only there for live sound.
 */
final class WordNet {
    private static final int CONV = 3, PER_CHANNEL = 4, SUM = 9, LOGISTIC = 14;
    private static final int STRIDE = 3;

    /** @param weights [out][length * in], or [channel][length] for a filter per channel; @param low and high what the original can express */
    private static final class Layer {
        final int kind, length;
        final float[][] weights;
        final float[] bias;
        final float low, high;
        Layer(int kind, int length, float[][] weights, float[] bias, float low, float high) {
            this.kind = kind;
            this.length = length;
            this.weights = weights;
            this.bias = bias;
            this.low = low;
            this.high = high;
        }
    }

    private final List<Layer> layers = new ArrayList<>();
    private final Flat f;

    /** @throws IllegalArgumentException when the file is not such a network */
    WordNet(byte[] file) {
        f = new Flat(file);
        try {
            read();
        } catch (IndexOutOfBoundsException e) {
            throw new IllegalArgumentException("damaged file", e);
        }
    }


    private void read() {
        int root = f.root(), codes = f.vector(root, 1), graph = f.table(f.vector(root, 2), 0), buffers = f.vector(root, 4);
        int tensors = f.vector(graph, 0), operators = f.vector(graph, 3);
        boolean ended = false;
        for (int i = 0; i < f.b.getInt(operators); i++) {
            int o = f.table(operators, i), index = f.field(o, 0), code = f.table(codes, index == 0 ? 0 : f.b.getInt(index));
            int old = f.field(code, 0), kind = old == 0 ? 0 : f.b.get(old);
            if (kind == LOGISTIC) ended = true;
            if (kind != CONV && kind != PER_CHANNEL && kind != SUM) continue;
            int[] in = f.ints(o, 1), out = f.ints(o, 2);
            layers.add(layer(kind, f.table(tensors, in[1]), f.table(tensors, in[2]), f.table(tensors, out[0]), buffers));
        }
        if (!ended || layers.size() < 2 || layers.get(0).kind != CONV || layers.get(layers.size() - 1).kind != SUM)
            throw new IllegalArgumentException("another kind of network");
    }

    private Layer layer(int kind, int weights, int bias, int out, int buffers) {
        int[] shape = f.ints(weights, 0);
        float[] scale = scales(weights), sum = scales(bias), result = scales(out);
        int rows = kind == PER_CHANNEL ? shape[3] : shape[0], length = kind == SUM ? 1 : shape[1];
        int w = data(weights, buffers), b = data(bias, buffers), size = f.b.getInt(w) / rows;
        float[][] values = new float[rows][size];
        float[] add = new float[rows];
        for (int r = 0; r < rows; r++) {
            add[r] = f.b.getInt(b + 4 + 4 * r) * sum[r % sum.length];
            for (int i = 0; i < size; i++)
                values[r][i] = f.b.get(w + 4 + (kind == PER_CHANNEL ? i * rows + r : r * size + i)) * scale[r % scale.length];
        }
        int zero = (int) f.b.getLong(f.vector(f.follow(f.field(out, 4)), 3) + 4);
        return new Layer(kind, length, values, add, (-128 - zero) * result[0], (127 - zero) * result[0]);
    }

    private float[] scales(int tensor) {
        int v = f.vector(f.follow(f.field(tensor, 4)), 2);
        float[] out = new float[f.b.getInt(v)];
        for (int i = 0; i < out.length; i++) out[i] = f.b.getFloat(v + 4 + 4 * i);
        return out;
    }

    private int data(int tensor, int buffers) { return f.vector(f.table(buffers, f.b.getInt(f.field(tensor, 2))), 0); }

    /** How sure it is every 30 ms, 0 to 1. The sound before the first step counts as silence. */
    double[] scores(float[][] features) {
        float[][] x = features;
        for (Layer l : layers) {
            int stride = l == layers.get(0) ? STRIDE : 1, rows = l.weights.length;
            int length = l.kind == SUM ? l.weights[0].length / x[0].length : l.length;
            float[][] out = new float[x.length / stride][rows];
            for (int t = 0; t < out.length; t++) {
                int first = t * stride + stride - length;
                for (int r = 0; r < rows; r++) {
                    float sum = l.bias[r];
                    float[] w = l.weights[r];
                    for (int k = Math.max(0, -first); k < length; k++) {
                        float[] at = x[first + k];
                        if (l.kind == PER_CHANNEL) { sum += w[k] * at[r]; continue; }
                        for (int c = 0, i = k * at.length; c < at.length; c++) sum += w[i + c] * at[c];
                    }
                    out[t][r] = Math.min(l.high, Math.max(l.low, sum));
                }
            }
            x = out;
            if (x.length == 0) return new double[0];
        }
        double[] out = new double[x.length];
        for (int i = 0; i < out.length; i++) out[i] = 1 / (1 + Math.exp(-x[i][0]));
        return out;
    }
}
